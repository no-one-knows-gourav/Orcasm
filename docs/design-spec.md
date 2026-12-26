# **Orcasm: Apple Silicon Multi-Agent Inference & Orchestration Framework Architecture & Design Spec**

Working Design Document & Technical Blueprint (December 2026\)

# **1\. Executive Vision & Why Apple Silicon?**

The proliferation of multi-agent software engineering workflows, local retrieval-augmented generation (RAG), and autonomous desktop systems has exposed critical flaws in traditional inference client design. Most developer tooling treats the underlying model provider as an abstract, remote HTTP/REST endpoint. When applied locally, this paradigm results in monolithic execution layers (e.g., standard Dockerized Ollama or naive llama.cpp bindings) that continuously compete with host system applications for memory, thermal limits, and hardware access.

This framework represents a strategic pivot: away from a basic HTTP wrapper, and toward an OS-level Multi-Agent Execution Harness & Scheduler engineered natively for macOS and Apple Silicon architecture.

## **Four Architectural Hardware Justifications**

### **1\. Unified Memory Architecture (UMA) & Zero-Copy Execution**

In traditional x86/PCIe architectures, executing inference across heterogeneous accelerators requires constant explicit synchronization and data replication over the PCIe bus between system RAM and discrete VRAM.

Apple Silicon bridges CPU, Metal GPU, and the Apple Neural Engine (ANE) across a shared, coherent, high-bandwidth Unified Memory pool. The framework utilizes this zero-copy memory fabric to:

* Eliminate host-to-device memory copy penalties completely.  
* Hook natively into macOS kernel memory pressure notifications (`dispatch_source_t` of type `DISPATCH_SOURCE_TYPE_MEMORYPRESSURE`).  
* Maintain dynamic, shared KV-cache arenas accessible to both GPU prefill/decode pipelines and CPU/ANE worker processes.  
* Flush suspended KV-cache state directly to APFS on high-speed NVMe flash without passing through redundant runtime buffers.

### **2\. Memory-Bandwidth-Bound Autoregressive Decoding**

The autoregressive decoding phase of language generation is strictly memory-bandwidth bound at batch size 1\. In this regime, computational execution units sit idle waiting for billions of parameter weights to be fetched from memory for every single generated token.

High-end Apple Silicon SoCs (M4 Max, M3/M5 Ultra) deliver between 819 GB/s and 1.2 TB/s of sustained memory bandwidth on machines configured with 128 GB to 512 GB of Unified Memory. Through deep integration with Apple's MLX engine—which leverages lazy array evaluation and just-in-time (JIT) Metal kernel fusion—this native scheduler yields sustained token throughput 21% to 87% higher than generalized cross-platform runtimes such as llama.cpp.

### **3\. Heterogeneous Tri-Core Hardware Scheduling**

Apple Silicon does not rely on a monolithic compute target or heavy driver stacks like NVIDIA CUDA. Each SoC integrates three distinct execution engines:

* High-Core-Count Metal GPU: Optimal for parallel tensor operations, large-batch prompt prefill, and floating-point autoregressive decode.  
* Apple Neural Engine (ANE): Fixed-function, ultra-low-power matrix inference engine running CoreML models (ideal for continuous embeddings, classification, reranking, and safety checks).  
* Asymmetric CPU (Performance & Efficiency Cores): Fine-grained control using Darwin Quality of Service (QoS) classes (`QOS_CLASS_USER_INTERACTIVE` vs `QOS_CLASS_BACKGROUND`) to schedule token stream framing, JSON parsing, tool calling, and OS IPC without consuming GPU resources.

### **4\. Local-First & Zero-Egress Agentic Operations**

Enterprise and desktop consumer adoption of autonomous agents is constrained by privacy risks, token egress expenses, and dynamic latency spikes over public APIs. This framework serves as the "Fastify/Hono for local Apple Silicon AI": an ultra-low-latency, zero-dependency, private execution harness allowing multi-agent swarms to run safely in background environments without cloud dependencies.

# **2\. Initial Brainstorm Context & macOS Packaging Basics**

Before focusing on an orchestration and inference harness, five macOS-specific architecture paths were evaluated to identify the highest leverage application of native platform primitives.

## **Initial Architectural Explorations**

* Path 1: Native Apple Silicon Inference API Framework (Selected & Expanded). Dedicated multi-agent execution harness, unified memory scheduler, and cooperative KV-cache manager built on top of MLX and CoreML.  
* Path 2: Local-First IPC & Unix Socket Router. High-throughput daemon layer operating over native POSIX domain sockets and managed by macOS `launchd`, focused strictly on inter-process microservices.  
* Path 3: macOS System-Bridge REST/RPC Framework. Headless API adapter orchestrating native macOS accessibility, JXA (JavaScript for Automation), AppleScript, and the macOS Keychain.  
* Path 4: Air-Gapped Local Agent & Tool-Server Framework. Strict loopback-bound automation agent tapping into macOS FSEvents and Spotlight (`mdfind`) indexing for local workstation operations.  
* Path 5: Zero-Config Bonjour / mDNS LAN API Framework. Ad-hoc peer-to-peer compute discovery engine using Apple's `dns-sd` subsystem to distribute worker tasks across local Macs on a Wi-Fi/Thunderbolt mesh.

## **Packaging & Runtime Guidelines**

To maintain deep platform integration without software bloat, the package adheres to the following deployment rules:

### **Architecture & Platform Constraints**

The npm manifest must enforce strict hardware and platform requirements via `package.json`:

```
{

  "name": "orcasm",
  "version": "0.1.0",
  "os": ["darwin"],
  "cpu": ["arm64"]
}
```

### **Zero Heavy Runtime Dependencies**

The core package distribution avoids external runtime dependencies. System orchestration is achieved via:

* Native macOS binary utilities (`/usr/bin/security`, `/usr/bin/dns-sd`, `/usr/bin/osascript`, `/usr/bin/mdfind`, `/bin/launchctl`).  
* Direct Node.js `node:net`, `node:child_process`, and `node:fs` APIs for process tree isolation.  
* A tiny precompiled Swift binary shim (\< 1.5 MB) deployed to intercept system signals and macOS Darwin dispatch sources.

### **Minimalist CLI Footprint**

Developers interact with a single executable command:

* `npx orcasm init`: Bootstrap configuration and local cache directories.  
* `npx orcasm doctor`: Audit system hardware, Unified Memory ceilings, Metal compiler availability, and Python/MLX bridges.  
* `npx orcasm dev`: Launch runtime orchestration with live localhost topology visualization.  
* `npx orcasm package`: Bundle application logic and agent graphs into lightweight native artifacts.

# **3\. Core Architecture: Multi-Agent Execution Harness & Scheduler**

The primary architectural bottleneck in local multi-agent environments is the key-value (KV) cache. In complex agentic graphs (such as Planner \$\\to\$ Researcher \$\\to\$ Coder \$\\to\$ Tester), agents cannot reliably share a single active context buffer without introducing quadratic attention explosion or cross-turn semantic confusion. Every concurrently executing agent requires an independent, isolated KV cache.

Consider a 24 GB M4 Pro system. After accounting for OS overhead and model weight allocation (e.g., an 8B model quantized to 4-bit requiring \~5.5 GB), approximately 10.2 GB remains for active context. In FP16 precision, an 8,192-token context window consumes roughly 3.4 GB of RAM. Consequently, a maximum of three agents can operate simultaneously before memory exhaustion. If a system attempts to launch 10 agents concurrently, standard runtimes trigger system paging or force full context eviction. Evicting state completely requires recomputing the entire prompt prefix (cold-start prefill), which is 40x slower than loading an existing cache directly into unified RAM.

```
+-----------------------------------------------------------------------------------+

|                        Node.js / TypeScript Orchestrator                          |
|  - Graph Topology Engine    - Task Priority Queue     - Dynamic KV Allocator      |
|  - Seatbelt Compiler        - Memory Pressure Hook    - Zero-Copy Paging FSM      |
+-----------------------------------------------------------------------------------+
                                   | (UDS / NDJSON Control Plane)
                                   v
+-----------------------------------------------------------------------------------+
|                      Native Swift System & Dispatch Daemon                        |
|  - DISPATCH_SOURCE_TYPE_MEMORYPRESSURE   - POSIX Signal Trap   - QoS Governance   |
+-----------------------------------------------------------------------------------+
                                   |
         +-------------------------+-------------------------+
         |                                                   |
         v (UDS Control / SHM)                               v (CoreML Model Runner)
+-------------------------------------+             +-------------------------------+
|      mlx-lm Python Subprocess       |             |   Apple Neural Engine (ANE)   |
|  - Metal GPU Compute Engine         |             |  - Fixed-Function Low-Power   |
|  - Prompt Prefill & Token Decode    |             |  - Embedding Generation       |
|  - Safetensors KV Paging (APFS)     |             |  - Vector Rerank & Guardrails |
+-------------------------------------+             +-------------------------------+
```

## **The Four Scheduler Pillars**

### **1\. Dynamic Tiered KV-Cache Allocation & Quantization**

The scheduler tracks memory allocation per agent through soft and hard thresholds:

* Active Allocations: Agents currently executing tokens maintain full-precision (FP16 or quantized 8-bit) representations directly in Metal-allocated Unified Memory buffers.  
* Quantized Hot-Swapping: When an agent transitions from `RUNNING` to `SUSPENDED` (e.g., waiting for external tool execution or child agent output), the runtime executes an in-memory 4-bit quantization transform (`q4`) on the agent's KV cache via MLX.  
* APFS Tiered Paging: Under elevated system memory demand, quantized KV caches are written directly to an NVMe cache directory as `.safetensors` chunks using `mx.save()`, dropping RAM footprint to 0 bytes for that node. When scheduled again, the cache is brought back into memory via `mx.load()` using zero-copy memory-mapped file access.  
* Immutable Prefix Deduplication: Common system prompts and developer definitions are maintained as immutable prefix tensors, shared across child nodes via pointer reference without memory duplication.

### **2\. Cooperative Preemption & Darwin Memory-Pressure Governance**

Preemption operates cooperatively on precise token generation boundaries. Rather than forcefully interrupting processes midway through a tensor calculation, the scheduler signals the local decode step through an atomic control flag:

* Priority Inversion Safeguards: Agents are assigned explicit priority weights (`CRITICAL`, `INTERACTIVE`, `BACKGROUND`). Interactive coding nodes yield execution cycles to emergency user interventions, but prevent background starvation via standard multi-level feedback aging.  
* Darwin Kernel Pressure Traps: A Swift-native helper monitors OS memory states through a `DispatchSourceMemoryPressure` hook:  
  * `NORMAL`: System operates without constraints. Soft agent allocations permitted to expand up to configured caps.  
  * `WARN`: System limits background concurrency. Background workers are signaled to pause decode cycles; caches for idle agents are quantized and written to disk.  
  * `CRITICAL`: Immediate cooperative suspension. The lowest-priority active agents yield compute immediately. All background KV buffers are flushed to APFS cache files, releasing unified buffers to prevent system beachballs and kernel panics.

### **3\. Hardware Engine Routing Topology**

Task assignment maps directly to hardware targets:

* Metal GPU (MLX Core): Heavy computational tasks, including large-scale prompt prefill, reasoning-agent decode, and high-context generation.  
* Apple Neural Engine (ANE via CoreML): Continuous embedding pipelines, text classification, semantic intent routing, and prompt injection filters, bypassing the GPU completely.  
* Efficiency CPU Cores (`QOS_CLASS_BACKGROUND`): JSON payload validation, dynamic Seatbelt sandbox compilation, log serialization, and POSIX domain socket routing.

### **4\. Coroutine Execution Lifecycle**

Agents run as asynchronous coroutines governed by a finite state machine (FSM):

```
       [INIT]
         |
         v
     [QUEUED] <---------\
      |      ^          |
      |      | (Resume) | (Preempt / Requeue)
      v      |          |
    [RUNNING] --------->+
      |      |
      |      v
      |   [SUSPENDED] (KV quantized in RAM)
      |      |
      |      v (Memory Pressure)
      |   [EVICTED]   (KV swapped to NVMe)
      v
    [DONE]
```

## **Conceptual Runtime Configuration**

```

import { SiliconRuntime, AgentDefinition } from 'orcasm';

const runtime = new SiliconRuntime({
  memoryBudgetGB: 18.0,
  kvQuantization: 'q4',
  cacheDir: '/tmp/silicon-cache',
  pressurePolicy: 'evict-lru',

  socketPath: '/tmp/orcasm.sock'
});

const planner = new AgentDefinition({
  name: 'system-planner',
  priority: 'interactive',
  targetEngine: 'metal-gpu',
  model: 'mlx-community/Qwen2.5-Coder-32B-Instruct-4bit',
  maxContextTokens: 16384,
  softMemoryCapMB: 4096
});

const researcher = new AgentDefinition({
  name: 'log-researcher',
  priority: 'background',
  targetEngine: 'ane-coreml',
  model: 'coreml-bge-large-en-v1.5',
  maxContextTokens: 4096,
  softMemoryCapMB: 1024
});

await runtime.initialize();
await Promise.all([
  runtime.schedule(planner, { prompt: 'Design refactor architecture' }),
  runtime.schedule(researcher, { prompt: 'Index codebase telemetry' })
]);
```

# **4\. High-Level Design Principles (5 Pillars)**

## **Pillar 1: Kernel-Enforced Capabilities, Not Prompt Guardrails**

Prompt engineering is an unreliable mechanism for enforcing system security. Autonomous local agents require strict isolation at the operating system kernel boundary. The framework implements zero-trust isolation using Apple's native Seatbelt security subsystem (`sandbox-exec`).

For every agent task, the scheduler dynamically compiles a custom Scheme-based sandbox profile (`.sb`). If a coding agent is assigned to modify files within `./src`, its OS-level process is prevented from issuing read or write syscalls outside that specific directory tree. Network requests, dynamic child process execution, and system-wide process enumeration are denied directly at the kernel boundary.

## **Pillar 2: Architectural Separation of Control and Data Planes**

Heavy model assets, context histories, source code repositories, and high-dimensional KV arrays reside securely on the data plane: local NVMe storage and zero-copy Unified Memory, managed under Seatbelt policies.

The control plane remains lightweight: unidirectional Unix Domain Socket (UDS) connections streaming newline-delimited JSON (NDJSON) tokens and status events. No binary model data or raw source code files are mixed into the control stream.

## **Pillar 3: Declarative Chip-Level Resource Contracts**

Agent definitions enforce explicit hardware-level compute budgets alongside OS-level sandbox permissions. Rather than allowing tasks to arbitrarily consume available hardware, every agent graph node defines:

* The computational acceleration target (`metal-gpu`, `ane-coreml`, `cpu-efficiency`).  
* The maximum soft and hard memory bounds for the context arena.  
* The preemption class and KV-quantization behavior under elevated host pressure.

## **Pillar 4: Script-as-Graph (Single Source of Truth)**

The multi-agent topology is declared entirely in code through a functional TypeScript domain-specific language (DSL). Executing `npx orcasm dev` analyzes the source AST, initializes runtime constraints, and serves an interactive localhost visualizer via WebSockets and React Flow/SVG.

The visualizer provides live status reflections of agent nodes (`QUEUED`, `RUNNING`, `SUSPENDED`, `EVICTED`), active KV memory usage, edge-level security authorizations (`READ`, `WRITE`, `IPC-ONLY`), and human execution checkpoints.

## **Pillar 5: Explicit Human-in-the-Loop (HITL) Gates**

Autonomous agents must not possess unchecked capabilities to execute system binaries or perform destructive file operations. The harness defines a first-class `HumanGate` architectural primitive.

When a workflow requires external system changes (e.g., executing compiler commands, running unit test suites, or writing to production disk), the active agent transitions to `SUSPENDED`. Its context is preserved in quantized memory while control drops to an interactive terminal prompt or visual dashboard for manual verification and confirmation.

# **5\. Reference Application: 3-Agent Apple CLI Coding Ecosystem**

To illustrate how these architectural boundaries operate in production, consider a multi-agent coding system designed to make changes to a local software repository and review CLI test outputs.

```
       +------------------------------------------------+
       |               Orchestrator Agent               |
       |  - Blind to Filesystem (No Read / No Write)    |
       |  - Controls Graph Turn Order via IPC Edges     |
       +------------------------------------------------+
               |                                ^
  (1) Directs  |                                | (4) Receives
      Change   v                                |     Test Analysis
       +--------------------+                   |
       |    Writer Agent    |                   |
       | - Metal GPU (MLX)  |                   |
       | - fsRead: ./src    |                   |
       | - fsWrite: ./src   |                   |
       | - allowExec: false |                   |
       +--------------------+                   |
               |                                |
               | (2) Code Ready                 |
               v                                |
       +====================+                   |
       |   HumanGate Node   |                   |
       | - User Verification|                   |
       | - Runs Terminal CLI|                   |
       +====================+                   |
               |                                |
               | (3) Standard Output            |
               v                                |
       +--------------------+                   |
       | Output Monitor Agt |-------------------+
       | - ANE / E-Cores    |
       | - fsRead: ./logs   |
       | - fsWrite: []      |
       +--------------------+
```

## **Node Permission & Architecture Summary**

| Node Identifier | Execution Target | Filesystem Read | Filesystem Write | Allow Exec | Network Access | Functional Role |
| :---- | :---- | :---- | :---- | :---- | :---- | :---- |
| **Writer Agent** | Metal GPU (MLX) | `./src` (Recursive) | `./src (Recursive)` | `false` | `false` | Ingests tickets, proposes refactors, writes code diffs to source files. |
| **HumanGate** | Native Workstation User | Unrestricted | Unrestricted | `true (Interactive)` | Unrestricted | Reviews source diffs, triggers local build commands, pipes stdout/stderr to log. |
| **Output Monitor** | ANE / Efficiency Cores | `./logs/cli.log` | None (\[\]) | `false` | `false` | Continuously evaluates build/test logs; produces structured diagnostic reports. |
| **Orchestrator** | Metal GPU (MLX) | None (`[]`) | None (\[\]) | `false` | `false` | Evaluates monitor reports; plans next tasks; coordinates agent turns over IPC. |

## **TypeScript Graph Definition**

```
import { 
  defineGraph, 
  AgentNode, 
  HumanGateNode, 
  MemoryBudget 

} from 'orcasm';

export const codingEcosystem = defineGraph('apple-cli-ecosystem', (g) => {
  const orchestrator = new AgentNode('orchestrator', {
    engine: 'metal-gpu',
    model: 'mlx-community/Qwen2.5-Coder-32B-Instruct-4bit',
    capabilities: {
      fsRead: [],
      fsWrite: [],
      allowExec: false,
      allowNetwork: false
    },
    resources: new MemoryBudget({ maxContextTokens: 8192, softCapMB: 2048 })
  });

  const writer = new AgentNode('writer', {
    engine: 'metal-gpu',
    model: 'mlx-community/Qwen2.5-Coder-32B-Instruct-4bit',
    capabilities: {
      fsRead: ['./src'],
      fsWrite: ['./src'],
      allowExec: false,
      allowNetwork: false
    },
    resources: new MemoryBudget({ maxContextTokens: 16384, softCapMB: 4096 })
  });

  const humanApproval = new HumanGateNode('user-verify-run', {
    message: 'Review source changes before running build harness',
    command: 'npm run test:local > ./logs/cli-output.log 2>&1'
  });

  const monitor = new AgentNode('output-monitor', {
    engine: 'ane-coreml',
    model: 'coreml-bge-reranker-large',
    capabilities: {
      fsRead: ['./logs/cli-output.log'],
      fsWrite: [],
      allowExec: false,
      allowNetwork: false
    },
    resources: new MemoryBudget({ maxContextTokens: 4096, softCapMB: 1024 })
  });

  // Declare explicit edge channels
  g.connect(orchestrator).to(writer).via('IPC_CONTROL');
  g.connect(writer).to(humanApproval).via('HUMAN_CHECKPOINT');
  g.connect(humanApproval).to(monitor).via('EXEC_STDOUT_PIPE');
  g.connect(monitor).to(orchestrator).via('DIAGNOSTIC_REPORT');
});
```

# **6\. Four Core Competitive Advantages**

## **1\. High-Performance Local Transport (UDS \+ NDJSON)**

Standard local AI harnesses wrap interactions inside standard loopback TCP/HTTP stacks, incurring dynamic IP stack overhead, port conflict risks, and serialization latencies.

This framework replaces loopback networking with local Unix Domain Sockets (UDS) paired with standard Newline-Delimited JSON (NDJSON) framing:

* Transport-Level Access Protection: Sockets are created with restricted POSIX mode permissions (`0600`), limiting control plane access strictly to the local OS user account.  
* Native Stream Backpressure: Socket connections explicitly handle Node.js stream `.write() === false` responses, pausing inference token pipelines until the receiving node issues a `drain` event.  
* Two-Tier Payload Architecture:  
  * Control Plane: Small control frames, operational states, and streaming generated tokens pass over the UDS connection via NDJSON.  
  * Data Plane: Bulk binary arrays—such as multimodal image inputs, saved KV cache files, and system audio buffers—are passed purely by file reference or zero-copy shared memory descriptors (`shm_open` / `mmap`), bypassing string serialization overhead entirely.

## **2\. Upfront Privilege Declaration ("Configure Once, Run Cleanly")**

Managing permissions on macOS often results in unpredictable security dialogues, broken child processes, and runtime crashes due to Transparency, Consent, and Control (TCC) restrictions.

The framework addresses this with an upfront capability declaration pattern:

* Declarative Seatbelt Compilation: File access permissions (`fsRead`, `fsWrite`) and process controls are compiled into explicit macOS Seatbelt definitions executed at spawn:

```
;; Sample generated Seatbelt profile
(version 1)
(deny default)
(allow process-exec (target self))
(allow file-read-data (subpath "/Users/local/dev/project/src"))
(allow file-write-data (subpath "/Users/local/dev/project/src"))
(deny network*)
```

* Keychain & Profile Integration: Authentication keys and secure environment secrets are stored in the macOS Keychain (`/usr/bin/security add-generic-password`). Dynamic browser tasks run inside isolated WebKit profiles (`~/Library/Application Support/<app>/sessions`).  
* Pre-Flight Diagnostic Health Checks: Running `npx orcasm doctor` inspects calling process entitlements, terminal TCC permissions (Full Disk Access, Accessibility), and pre-warms runtime caches before workload execution begins.

## **3\. Recyclable UI/UX Primitives Survey**

To accelerate the creation of desktop agent software, the framework provides a library of specialized UI components optimized for desktop shells (Tauri v2 / WKWebView):

| Application Category | Production Example | Core Recyclable Primitives |
| :---- | :---- | :---- |
| **Agentic Coding & Ops** | Autonomous refactoring agent, test runner | `<TopologyCanvas/>`, `<HumanGateCard/>`, `<PermissionMatrix/>` |
| **Personal Knowledge & RAG** | Workstation indexer, private document vault | `<KnowledgeGraph/>`, `<StreamThread/>`, `<HardwareHUD/>` |
| **Multimodal & Local Media** | Audio transcription, video frame search | `<HardwareHUD/>`, `<StreamThread/>`, `<TopologyCanvas/>` |
| **System & Telemetry Harness** | Performance profiler, build-trace analyzer | `<HardwareHUD/>`, `<PermissionMatrix/>`, `<HumanGateCard/>` |
| **Conversational Desktop Copilot** | Spotlight-style screen/clipboard assistant | `<StreamThread/>`, `<HumanGateCard/>`, `<HardwareHUD/>` |

### **High-Leverage Starter Kit (6 Composable Primitives)**

* `<TopologyCanvas/>`: Hardware-accelerated canvas (React Flow/SVG) visualizing the live multi-agent execution topology, node states, and active data-transfer rates.  
* `<HumanGateCard/>`: An interactive approval card displaying file diffs, command payloads, and risk levels with explicit Approve/Reject controls.  
* `<StreamThread/>`: Low-latency token-rendering view with syntax highlighting, streaming Markdown formatting, and millisecond-interval time-to-first-token (TTFT) counters.  
* `<HardwareHUD/>`: Real-time system monitor displaying Unified Memory allocation, Metal GPU saturation, ANE activity indicators, and NVMe cache swap throughput.  
* `<KnowledgeGraph/>`: Force-directed graph representing personal context indexing vectors, active documents, and semantic cluster nodes.  
* `<PermissionMatrix/>`: Visual security inspector detailing verified Seatbelt profiles, filesystem boundaries, network access states, and Keychain references.

## **4\. Declarative Asynchronous Personalization (PersonalContext)**

Rather than requiring expensive context-stuffing or blocking indexing jobs, personal agent customization is handled by an asynchronous background ingestion daemon:

* Event-Driven Ingestion: Hooks natively into the macOS `FSEvents` subsystem to track file system updates in monitored paths without polling.  
* Background Resource Utilization: Document extraction, chunking, and metadata parsing are pinned to Darwin Efficiency cores (`QOS_CLASS_BACKGROUND`).  
* In-Flight PII Redaction: Text chunks are scrubbed of local identifiers (e.g., API credentials, card numbers, user identities) via regex and local CoreML ner-taggers prior to indexing.  
* Vector Embeddings via ANE: Clean chunks are vectorized on the Apple Neural Engine and written to a local disk index.  
* Read-Only Agent Attachment: Running agents link to the shared store as a read-only context interface.

```

import { definePersonalContext, FSEventTrigger } from 'orcasm';

export const dailyJournalContext = definePersonalContext('journal-sync', {
  watcher: new FSEventTrigger({
    paths: ['/Users/local/Documents/Notes/Daily'],
    latency: 2.0 // debounce seconds
  }),
  qos: 'background',
  redactPII: true,
  embeddingTarget: 'ane-coreml',
  vectorModel: 'coreml-bge-small-en-v1.5',
  storagePath: '/Users/local/Library/Application Support/silicon/indices/journal'
});
```

# **7\. Developer Experience & Operational Tooling**

## **Zero-Config Runtime & Model Management**

The developer toolchain automates environment setup through `npx orcasm doctor`:

* Asset Discovery: Automatically scans and maps models from existing MLX directories, Ollama stores (`~/.ollama/models`), and Hugging Face local caches (`~/.cache/huggingface/hub`).  
* Isolated Runtime Cache: Installs and manages isolated virtual dependencies and pre-compiled Swift shims within `~/.cache/orcasm`.  
* Atomic Model Fetching: Model downloads use atomic staging files (`.download` \$\\to\$ target rename) with resumable byte-ranges to prevent corrupted state from interrupted transfers.  
* System Threshold Monitoring: Reads hardware parameters via `sysctl` (`hw.memsize`, `hw.ncpu`, `machdep.cpu.brand_string`). Emits operational warnings if configured agent graphs exceed 80% of physical Unified Memory.

## **Time-Travel Debugging & Event-Sourced IPC Tracing**

When initialized with `record: true`, the runtime logs control signals, token chunks, preemption triggers, and human checkpoint responses into a local `.ndjson` session log:

* Step-by-Step Replay: Developers can step forward and backward through graph execution sequences inside the localhost visualizer.  
* Deterministic State Reconstruction: Re-inject recorded inputs to reproduce race conditions, logic errors, or preemption issues without re-running model inference.

## **Native Packaging Without WebView CORS Constraints**

Building cross-platform desktop AI apps using frameworks like Tauri or Electron often introduces Cross-Origin Resource Sharing (CORS) blocks, local origin limits, and complex Content Security Policies (CSP) when connecting to local APIs.

This framework resolves these issues by embedding a direct UDS-to-WebView native bridge. Communication flows through an internal binary IPC socket, bypassing browser network limitations entirely. Packaging is initiated through a single command:

```

npx orcasm package --target tauri-v2 --app-name "CodeHarness"

```

This compiles TypeScript definitions, bundles the Swift daemon shim, writes out Seatbelt configurations, and yields an optimized native macOS `.app` bundle.

## **Smart Intent-Based Model Auto-Tiering**

Developers can declare abstract model requirements instead of hardcoding model tags. The runtime inspects system hardware and selects the optimal quantized MLX build:

```
const agent = new AgentNode('planner', {
  tier: 'tier:coder-high-context' 
  // Resolves to Qwen2.5-Coder-32B-Instruct-4bit on 64GB+ systems
  // Resolves to Qwen2.5-Coder-7B-Instruct-4bit on 16GB/24GB systems
});
```

## **Local Security & Zero-Egress Visual Verification**

The visualizer and CLI display real-time security status indicators. An air-gap verification badge confirms active Seatbelt policies (`(deny network*)`). Payload telemetry is redacted by default to ensure private keys and sensitive source lines are never leaked to logs or external services without explicit configuration (`debugPayloads: true`).

# **8\. Focused Study Roadmap & Learning Milestones**

## **Core Systems Curriculum**

### **1\. Unix Systems Fundamentals**

* Process Lifecycle: Master `fork(2)`, `execve(2)`, wait states, zombie reaping, and POSIX signal handling (`SIGINT`, `SIGTERM`, `SIGHUP`).  
* IPC & Unix Domain Sockets: Implement Node.js `net.createServer` over local filesystem paths, manage stale socket cleanup, and implement atomic file locks.  
* Wire Framing Protocols: Stream framing using NDJSON parsing and fixed length-prefixed binary buffers over dynamic chunk boundaries.  
* macOS Platform Primitives: Study Darwin `dispatch_source_t` APIs, `launchd` service plist configurations, and `/usr/bin/sandbox-exec` profile specifications.

### **2\. Concurrency & Scheduling Theory**

* Cooperative vs Preemptive Scheduling: Managing cooperative preemption points on token generation boundaries without compute thrashing.  
* Dynamic Queue Policies: Implement Multi-Level Feedback Queues (MLFQ) with dynamic aging to prevent starvation of low-priority background agents.  
* Stream Flow Control: Handle producer-consumer velocity mismatches using stream backpressure hooks (`readable`, `writable`, `drain`).

### **3\. API Framework & Runtime Design**

* Onion Architecture: Implementing functional middleware layers (similar to Koa/Hono) to validate requests, enforce memory budgets, and manage audit logs.  
* Reactive Streaming Protocols: Streaming asynchronous generators (`AsyncGenerator<T>`), Web Streams APIs, and Server-Sent Events (SSE).  
* Subprocess RPC Interfaces: Design resilient JSON-RPC interfaces over standard input/output (`stdin`/`stdout`) to control persistent child worker engines (`mlx-lm`).

## **Four-Stage Build-to-Learn Path**

```
Stage 1: Echo Server over UDS
  └── Native Node.js UDS server with stream backpressure & stale-socket cleanup.
        │
Stage 2: Streaming & Cancellation
  └── Add AsyncGenerators, cooperative token-boundary aborts, and NDJSON framing.
        │
Stage 3: MLX Integration
  └── Persistent Python worker managing mlx-lm, stream_generate, and prompt caching.
        │
Stage 4: Multi-Agent Preemption & Swapping
  └── 2-agent priority scheduler with dynamic KV-cache eviction (RAM -> APFS) & resume.
```

