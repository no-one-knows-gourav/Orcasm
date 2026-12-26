"""Runs a model on the GPU with MLX. See worker_base.py for the messages."""

import functools

import worker_base
from worker_base import BaseGeneration, error_reply

# How many tokens of a prompt to read before others get a turn.
PROMPT_STEP = 512


class Generation(BaseGeneration):
    """Its context is a list with one entry per layer. It is empty while the
    generation is in the batch, which then holds it."""

    file_type = ".safetensors"

    def create_context(self):
        self.sampler = sampler_for(self.request["temperature"], self.request["topP"])
        self.context = make_prompt_cache(model)

    def read_prompt(self):
        """Reads one piece of the prompt, so that others can run in between."""
        # The last token is separate: only there do we need the model's output,
        # which is very large.
        size = min(PROMPT_STEP, len(self.unread) - 1)
        if size > 0:
            model(mx.array([self.unread[:size]]), cache=self.context)
            mx.eval([layer.state for layer in self.context])
            self.unread = self.unread[size:]
        if len(self.unread) == 1:
            output = model(mx.array([self.unread]), cache=self.context)
            self.next_token = choose_tokens(output, [self.sampler])
            mx.eval(self.next_token)
            self.unread = []
        mx.clear_cache()
        return self.token_reply("", size_in_mb(self.context))

    def evict(self):
        batch.remove([self])
        succeeded = super().evict()
        mx.clear_cache()  # give the memory back to macOS
        return succeeded

    def save_context(self):
        mx.synchronize()  # the next token may still be in progress
        save_prompt_cache(self.file, self.context)

    def load_context(self):
        self.context = load_prompt_cache(self.file)
        mx.eval([layer.state for layer in self.context])  # read it now


class Batch:
    """Generations that produce their tokens together.

    For one token, the model has to read all of its weights from memory, and
    that takes most of the time. A batch reads them once for all its members.

    The contexts of the members are merged into one block per layer. Shorter
    ones are padded to the length of the longest.
    """

    def __init__(self):
        self.members = []
        self.context = []
        self.tokens = None  # the next token of every member
        self.steps = 0

    def select(self, members):
        """Changes who is in the batch. Costs nothing if they are in already."""
        if set(members) == set(self.members):
            return
        self.split()
        if not members:
            return
        layers = zip(*(member.context for member in members))
        for member in members:
            member.context = []
        for parts in layers:
            layer = parts[0]
            if len(parts) > 1:
                layer = layer.merge(parts)
                mx.eval(layer.state)  # now, so that we never hold everything twice
            self.context.append(layer)
        self.tokens = mx.concatenate([member.next_token for member in members])
        self.members = list(members)
        mx.clear_cache()

    def split(self):
        """Gives every member its own context back."""
        for index, member in enumerate(self.members):
            member.next_token = self.tokens[index : index + 1]
        for number, layer in enumerate(self.context):
            parts = [layer]
            if len(self.members) > 1:
                parts = [layer.extract(index) for index in range(len(self.members))]
                mx.eval([part.state for part in parts])
            self.context[number] = layer = None
            for member, part in zip(self.members, parts):
                member.context.append(part)
        self.members, self.context, self.tokens = [], [], None

    def remove(self, generations):
        self.select([member for member in self.members if member not in generations])

    def step(self):
        """Returns one token and one context size for every member."""
        tokens = self.tokens
        output = model(tokens[:, None], cache=self.context)
        self.tokens = choose_tokens(output, [member.sampler for member in self.members])
        # Starts working on the next tokens while we send the current ones.
        mx.async_eval(self.tokens)
        self.steps += 1
        if self.steps % 256 == 0:
            mx.clear_cache()

        lengths = [m.prompt_tokens + m.completion_tokens for m in self.members]
        share = size_in_mb(self.context) / len(self.members) / max(lengths)
        return zip(tokens.tolist(), [length * share for length in lengths])


def size_in_mb(context):
    return sum(layer.nbytes for layer in context) / 1e6


def choose_tokens(output, samplers):
    """Picks the next token of every member from the model's output."""
    scores = output[:, -1, :]
    scores = scores - mx.logsumexp(scores, axis=-1, keepdims=True)
    if len(set(samplers)) == 1:
        return samplers[0](scores)
    return mx.concatenate(
        [sampler(scores[i : i + 1]) for i, sampler in enumerate(samplers)]
    )


@functools.lru_cache(maxsize=64)  # equal settings share one sampler
def sampler_for(temperature, top_p):
    return make_sampler(temp=temperature, top_p=top_p)


def produce(selected):
    """Takes one step with each generation. Yields (generation, reply) pairs."""
    reading = []
    writing = []
    for generation in selected:
        final = generation.final_reply()
        if final:
            yield generation, final
        elif generation.unread or not generation.started:
            reading.append(generation)
        else:
            writing.append(generation)

    # A few kinds of models cannot be batched. Their generations take turns.
    can_batch = all(hasattr(g.context[0], "merge") for g in writing if g.context)
    for group in [writing] if can_batch and writing else [[g] for g in writing]:
        try:
            for generation in group:
                generation.load()
            batch.select(group)
            members = batch.members
            results = list(batch.step())
        except Exception as error:
            batch.__init__()  # its contents may be damaged
            for generation in group:
                yield generation, error_reply(error)
            continue
        for generation, (token, context_mb) in zip(members, results):
            yield generation, generation.accept(token, context_mb)

    for generation in reading:
        try:
            generation.load()
            if not generation.started:
                generation.start()
            reply = generation.read_prompt()
        except Exception as error:
            reply = error_reply(error)
        yield generation, reply


worker_base.begin()
try:
    import mlx.core as mx
    from mlx_lm import load
    from mlx_lm.models.cache import (
        load_prompt_cache,
        make_prompt_cache,
        save_prompt_cache,
    )
    from mlx_lm.sample_utils import make_sampler

    model, tokenizer, config = load(worker_base.model_name, return_config=True)
except Exception as error:
    worker_base.fail_to_load(error)

BaseGeneration.tokenizer = tokenizer
BaseGeneration.context_length = config.get("max_position_embeddings", 4096)
batch = Batch()


def keep_model_ready(ready):
    """While we generate, macOS may not compress or move the model's memory."""
    limit = mx.device_info()["max_recommended_working_set_size"] if ready else 0
    mx.synchronize()
    mx.set_wired_limit(limit)


worker_base.serve(Generation, produce, batch.remove, keep_model_ready)
