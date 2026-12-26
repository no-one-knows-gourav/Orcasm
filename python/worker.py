"""Runs one MLX model for Orcasm. Started by src/engines/worker-process.ts.

Usage: worker.py <model> <folder for evicted contexts>

Reads one JSON message per line from standard input:
    {"type": "start", "id": 1, "messages": [...], "maxTokens": 100,
     "temperature": 0.7, "topP": 1}
    {"type": "next", "ids": [1, 2]} produce one more token for each, together
    {"type": "cancel", "id": 1}     make the following "next" the last one
    {"type": "evict", "id": 1}      move a paused generation's context to disk

Writes one JSON message per line to standard output:
    {"type": "ready", "id": 0}      once, after loading
and exactly one of these for every id in a "next":
    {"type": "token", "id": 1, "text": "...", "contextMB": 12.5}
    {"type": "done", "id": 1, "reason": "stop", "promptTokens": 9,
     "completionTokens": 5}
    {"type": "error", "id": 1, "message": "...", "invalidRequest": false}
and for every "evict":
    {"type": "evicted", "id": 1, "succeeded": true}

The text of a token may be empty, for example while a long prompt is being read.

Several generations can be open at once. One that receives no "next" is paused:
it uses no computing power, but its context stays in memory unless it is
evicted. The following "next" loads an evicted context again by itself.
"""

import functools
import json
import os
import queue
import shutil
import signal
import sys
import threading

# Ctrl+C reaches every process in the terminal. Orcasm handles it and then
# closes our input, so we ignore the signal itself.
signal.signal(signal.SIGINT, signal.SIG_IGN)

# Keep the real standard output for messages only. Anything that a library
# prints goes to standard error instead, where it cannot corrupt a message.
messages_out = os.fdopen(os.dup(1), "w", encoding="utf-8")
os.dup2(2, 1)

# Contexts contain private conversations, so only this user may read the files.
os.umask(0o077)
model_name, contexts_folder = sys.argv[1:]
own_folder = os.path.join(contexts_folder, str(os.getpid()))

# How many tokens of a prompt to read before others get a turn.
PROMPT_STEP = 512

requests = queue.Queue()
cancelled_ids = set()


class InvalidRequest(Exception):
    pass


def send(**message):
    messages_out.write(json.dumps(message) + "\n")
    messages_out.flush()


def exit_now(code):
    # Not sys.exit(): its cleanup crashes Python while read_input() is still
    # using our input in the other thread.
    shutil.rmtree(own_folder, ignore_errors=True)
    os._exit(code)


def delete_leftovers():
    """Deletes contexts of workers that were killed before they could clean up."""
    if not os.path.isdir(contexts_folder):
        return
    for name in os.listdir(contexts_folder):
        if not name.isdecimal():
            continue  # not made by a worker
        try:
            os.kill(int(name), 0)  # signal 0 only asks whether it is running
        except ProcessLookupError:
            shutil.rmtree(os.path.join(contexts_folder, name), ignore_errors=True)
        except PermissionError:
            pass  # it is running, as another user


def read_input():
    """Runs in its own thread, so we notice a cancel while generating."""
    for line in sys.stdin.buffer:
        message = json.loads(line)
        if message["type"] == "cancel":
            cancelled_ids.add(message["id"])
        else:
            requests.put(message)
    # The input ended, so Orcasm has closed us or has crashed. Exit right away,
    # or the model would stay in memory with nobody using it.
    exit_now(0)


class Generation:
    """One answer in progress."""

    def __init__(self, request):
        self.id = request["id"]
        self.request = request
        self.started = False
        # What the model remembers of the conversation: one entry per layer.
        # Empty while the generation is in the batch, which then holds it.
        self.context = []
        self.unread = []  # the part of the prompt that the model has not read
        self.next_token = None  # chosen, but not yet sent or shown to the model
        self.completion_tokens = 0
        self.finish_reason = None
        self.file = os.path.join(own_folder, f"{self.id}.safetensors")
        self.evicted = False

    def start(self):
        request = self.request
        try:
            prompt = tokenizer.apply_chat_template(
                request["messages"], add_generation_prompt=True
            )
        except Exception as error:
            raise InvalidRequest(f"The model cannot use these messages: {error}")

        limit = min(context_length, request.get("maxContextTokens") or context_length)
        space_left = limit - len(prompt)
        if space_left < 1:
            raise InvalidRequest(
                f"The conversation has {len(prompt)} tokens, but the limit is {limit}"
            )
        self.unread = prompt
        self.prompt_tokens = len(prompt)
        self.max_tokens = min(request["maxTokens"], space_left)
        self.sampler = sampler_for(request["temperature"], request["topP"])
        self.detokenizer = tokenizer.detokenizer  # turns tokens into text
        self.context = make_prompt_cache(model)
        self.started = True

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

    def accept(self, token, context_mb):
        """Adds a token to the answer and returns the reply to send."""
        self.completion_tokens += 1
        if token in tokenizer.eos_token_ids:
            self.finish_reason = "stop"
        else:
            self.detokenizer.add_token(token)
            if self.completion_tokens == self.max_tokens:
                self.finish_reason = "length"
        if self.finish_reason:
            self.detokenizer.finalize()
        text = self.detokenizer.last_segment
        if self.finish_reason and not text:
            return self.done_reply(self.finish_reason)
        return self.token_reply(text, context_mb)

    def token_reply(self, text, context_mb):
        return {"type": "token", "text": text, "contextMB": context_mb}

    def done_reply(self, reason):
        return {
            "type": "done",
            "reason": reason,
            "promptTokens": self.prompt_tokens if self.started else 0,
            "completionTokens": self.completion_tokens,
        }

    def evict(self):
        """Returns False if saving failed. The context then stays in memory."""
        if self.evicted:
            return True
        batch.remove([self])
        mx.synchronize()  # the next token may still be in progress
        try:
            os.makedirs(own_folder, exist_ok=True)
            save_prompt_cache(self.file, self.context)
        except Exception as error:  # for example, the disk is full
            print(f"Could not save a context: {error}", file=sys.stderr)
            self.delete_file()
            return False
        self.evicted = True
        self.context = []
        mx.clear_cache()  # give the memory back to macOS
        return True

    def load(self):
        """Undoes evict()."""
        if not self.evicted:
            return
        self.context = load_prompt_cache(self.file)
        mx.eval([layer.state for layer in self.context])  # read it now
        self.delete_file()

    def delete_file(self):
        self.evicted = False
        if os.path.exists(self.file):
            os.remove(self.file)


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


def error_reply(error):
    return {
        "type": "error",
        "message": str(error) or type(error).__name__,
        "invalidRequest": isinstance(error, InvalidRequest),
    }


def produce(selected):
    """Takes one step with each generation. Yields (generation, reply) pairs."""
    reading = []
    writing = []
    for generation in selected:
        if generation.id in cancelled_ids:
            yield generation, generation.done_reply("cancelled")
        elif generation.finish_reason:
            yield generation, generation.done_reply(generation.finish_reason)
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


delete_leftovers()

# Started before loading, so that we can also be closed while loading.
threading.Thread(target=read_input, daemon=True).start()

try:
    import mlx.core as mx
    from mlx_lm import load
    from mlx_lm.models.cache import (
        load_prompt_cache,
        make_prompt_cache,
        save_prompt_cache,
    )
    from mlx_lm.sample_utils import make_sampler

    model, tokenizer, config = load(model_name, return_config=True)
except Exception as error:
    send(
        type="error",
        id=0,
        message=f"Could not load the model {model_name}. "
        f"Is it downloaded? ({type(error).__name__}: {error})",
    )
    exit_now(1)

context_length = config.get("max_position_embeddings", 4096)
send(type="ready", id=0)

generations = {}
batch = Batch()


def keep_model_ready(ready):
    """While we generate, macOS may not compress or move the model's memory."""
    limit = mx.device_info()["max_recommended_working_set_size"] if ready else 0
    mx.synchronize()
    mx.set_wired_limit(limit)


while True:
    request = requests.get()
    if request["type"] == "start":
        if not generations:
            keep_model_ready(True)
        generations[request["id"]] = Generation(request)
    elif request["type"] == "evict":
        succeeded = generations[request["id"]].evict()
        send(type="evicted", id=request["id"], succeeded=succeeded)
    else:
        finished = []
        for generation, reply in produce([generations[id] for id in request["ids"]]):
            if reply["type"] != "token":
                finished.append(generation)
                del generations[generation.id]
                cancelled_ids.discard(generation.id)
                generation.delete_file()
            send(id=generation.id, **reply)
        if finished:
            batch.remove(finished)  # frees the memory of their contexts
            del finished, generation
            if not generations:
                keep_model_ready(False)
