"""Runs a model on the Neural Engine with Core ML. See worker_base.py for the
messages.

The Neural Engine cannot run any model as it is. Its program is fixed: every
input has one size, and so has the context. So models have to be converted
first. This worker runs those that ANEMLL (https://github.com/Anemll/Anemll)
made as one file. Their program has two functions:

    infer     reads one token
    prefill   reads a block of tokens at once, which is much faster per token

Both predict what comes after each token that they read.
"""

import functools
import glob
import json
import os
from pathlib import Path

import worker_base
from worker_base import BaseGeneration, error_reply

INPUTS = {"input_ids", "position_ids", "causal_mask", "current_pos"}


class Generation(BaseGeneration):
    """Its context is a Core ML "state", which has its full size from the start."""

    file_type = ".npz"

    def create_context(self):
        self.context = program.functions["infer"].make_state()
        self.position = 0  # how many tokens the model has read
        self.last_token = None  # sent, but not yet read by the model

    def read_prompt(self):
        """Reads one piece of the prompt, so that others can run in between."""
        count = min(program.block_size, len(self.unread))
        if self.position + program.block_size > program.context_length:
            count = 1  # there is no space left for a whole block
        scores = program.read(self.unread[:count], self.position, self.context)
        self.position += count
        self.unread = self.unread[count:]
        if not self.unread:
            self.next_token = self.choose(scores)
        return self.token_reply("", program.context_mb)

    def write(self):
        if self.next_token is None:
            scores = program.read([self.last_token], self.position, self.context)
            self.position += 1
            self.next_token = self.choose(scores)
        self.last_token, self.next_token = self.next_token, None
        return self.accept(self.last_token, program.context_mb)

    def choose(self, scores):
        scores = mx.array(scores)[None]
        scores = scores - mx.logsumexp(scores, axis=-1, keepdims=True)
        sampler = sampler_for(self.request["temperature"], self.request["topP"])
        return sampler(scores).item()

    def save_context(self):
        # Core ML returns 32-bit numbers, but the state has only 16 bits.
        parts = {
            name: self.context.read_state(name).astype(np.float16)
            for name in program.state_names
        }
        np.savez(self.file, **parts)

    def load_context(self):
        self.context = program.functions["infer"].make_state()
        with np.load(self.file) as parts:
            for name in program.state_names:
                self.context.write_state(name, parts[name].astype(np.float32))


class Inputs:
    """The inputs of a function. The same arrays are used for every call.

    About a second after a call, Core ML lets go of its inputs, in a thread of
    its own. If that was the last reference to an array, Python would delete it
    there, which crashes the process (seen with coremltools 9.0). So we keep the
    arrays, and more than enough references to each: two threads that count at
    the same moment can miscount.
    """

    def __init__(self, length, context_length):
        self.tokens = np.zeros((1, length), dtype=np.int32)
        self.positions = np.zeros(length, dtype=np.int32)
        # 32 bits, or coremltools would make a copy, which nobody keeps.
        self.mask = np.zeros((1, 1, length, context_length), dtype=np.float32)
        self.start = np.zeros(1, dtype=np.int32)
        self.references = [list(self.by_name().values()) for _ in range(10_000)]

    def by_name(self):
        return {
            "input_ids": self.tokens,
            "position_ids": self.positions,
            "causal_mask": self.mask,
            "current_pos": self.start,
        }


class Program:
    """A converted model. Its own description says how large everything is."""

    def __init__(self, folder):
        files = glob.glob(os.path.join(glob.escape(folder), "*.mlmodelc"))
        described = {}
        if len(files) == 1:
            with open(os.path.join(files[0], "metadata.json"), encoding="utf-8") as file:
                described = {f["name"]: f for f in json.load(file)[0].get("functions", [])}
        inputs = [
            {each["name"] for each in function["inputSchema"]}
            for function in described.values()
        ]
        if set(described) != {"infer", "prefill"} or inputs != [INPUTS, INPUTS]:
            raise ValueError(
                "this is not a model that Orcasm can run on the Neural Engine. "
                'It needs one made by ANEMLL as a single file, called "monolithic"'
            )

        shapes = {
            each["name"]: json.loads(each["shape"])
            for each in described["prefill"]["inputSchema"]
        }
        _, _, self.block_size, self.context_length = shapes["causal_mask"]
        states = described["infer"]["stateSchema"]
        self.state_names = [state["name"] for state in states]
        numbers = sum(np.prod(json.loads(state["shape"])) for state in states)
        self.context_mb = float(numbers) * 2 / 1e6  # 16 bits each
        # The scores of all possible tokens come in several parts, in order.
        self.outputs = sorted(
            (each["name"] for each in described["infer"]["outputSchema"]),
            key=lambda name: int(name.removeprefix("logits") or 0),
        )
        # Row n hides everything after token n: a model may not see the future.
        size = self.context_length
        self.mask = np.triu(np.full((size, size), -np.inf, dtype=np.float32), k=1)
        self.inputs = {length: Inputs(length, size) for length in (1, self.block_size)}
        # "CPU and Neural Engine" means: never the GPU, which is for others.
        self.functions = {
            name: ct.models.CompiledMLModel(
                files[0], ct.ComputeUnit.CPU_AND_NE, function_name=name
            )
            for name in described
        }

    def read(self, tokens, position, context):
        """Reads up to one block. Returns the scores for what comes next."""
        size = 1 if len(tokens) == 1 else self.block_size
        inputs = self.inputs[size]
        # A block is always full. The model does write the filling into its
        # context, but the mask hides it, and later tokens replace it.
        inputs.tokens[0] = tokens + [0] * (size - len(tokens))
        inputs.positions[:] = range(position, position + size)
        inputs.mask[0, 0] = self.mask[position : position + size]
        inputs.start[0] = position
        function = self.functions["infer" if size == 1 else "prefill"]
        output = function.predict(inputs.by_name(), context)
        last = len(tokens) - 1
        parts = [output[name][0, last] for name in self.outputs]
        return np.concatenate(parts).astype(np.float32)


@functools.lru_cache(maxsize=64)
def sampler_for(temperature, top_p):
    return make_sampler(temp=temperature, top_p=top_p)


def produce(selected):
    """Takes one step with each generation. Yields (generation, reply) pairs."""
    for generation in selected:
        reply = generation.final_reply()
        try:
            if not reply:
                generation.load()
                if not generation.started:
                    generation.start()
                if generation.unread:
                    reply = generation.read_prompt()
                else:
                    reply = generation.write()
        except Exception as error:
            reply = error_reply(error)
        yield generation, reply


worker_base.begin()
try:
    import coremltools as ct
    import mlx.core as mx
    import numpy as np
    from huggingface_hub import snapshot_download
    from mlx_lm.sample_utils import make_sampler
    from mlx_lm.tokenizer_utils import load as load_tokenizer

    # We share the code that turns tokens into text and picks the next token
    # with the GPU worker, but this one has to leave the GPU alone.
    mx.set_default_device(mx.cpu)
    mx.disable_compile()  # on the CPU, this would start a C compiler
    folder = worker_base.model_name
    if not os.path.isdir(folder):
        folder = snapshot_download(folder)
    program = Program(folder)
    BaseGeneration.tokenizer = load_tokenizer(Path(folder))
except Exception as error:
    worker_base.fail_to_load(error)

BaseGeneration.context_length = program.context_length
worker_base.serve(Generation, produce)
