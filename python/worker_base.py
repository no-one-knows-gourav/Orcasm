"""What all workers share. A worker runs one model for Orcasm, in a process of
its own. Started by src/engines/worker-process.ts.

Usage: <name>_worker.py <model> <folder for evicted contexts>

Reads one JSON message per line from standard input:
    {"type": "start", "id": 1, "messages": [...], "maxTokens": 100,
     "temperature": 0.7, "topP": 1}
                                    a message may have "images", a list of JPEG
                                    files as base64, for vision_worker.py only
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


def begin():
    """Call this before loading, so that we can also be closed while loading."""
    delete_leftovers()
    threading.Thread(target=read_input, daemon=True).start()


def fail_to_load(error):
    hint = "Is it downloaded?"
    if isinstance(error, ModuleNotFoundError):
        hint = "A Python package is missing. To see which, run: npx orcasm doctor"
    send(
        type="error",
        id=0,
        message=f"Could not load the model {model_name}. "
        f"{hint} ({type(error).__name__}: {error})",
    )
    exit_now(1)


class BaseGeneration:
    """One answer in progress. Subclasses know how to keep and use a context."""

    # Set once the model is loaded.
    tokenizer = None
    context_length = 0

    def __init__(self, request):
        self.id = request["id"]
        self.request = request
        self.started = False
        self.context = None  # what the model remembers of the conversation
        self.unread = []  # the part of the prompt that the model has not read
        self.next_token = None  # chosen, but not yet sent or shown to the model
        self.completion_tokens = 0
        self.finish_reason = None
        self.file = os.path.join(own_folder, f"{self.id}{self.file_type}")
        self.evicted = False

    def encode(self):
        """Turns the messages into the tokens of the prompt."""
        return self.tokenizer.apply_chat_template(
            self.request["messages"], add_generation_prompt=True
        )

    def start(self):
        request = self.request
        try:
            prompt = self.encode()
        except Exception as error:
            raise InvalidRequest(f"The model cannot use these messages: {error}")

        limit = min(
            self.context_length, request.get("maxContextTokens") or self.context_length
        )
        space_left = limit - len(prompt)
        if space_left < 1:
            raise InvalidRequest(
                f"The conversation has {len(prompt)} tokens, but the limit is {limit}"
            )
        self.unread = prompt
        self.prompt_tokens = len(prompt)
        self.max_tokens = min(request["maxTokens"], space_left)
        self.detokenizer = self.tokenizer.detokenizer  # turns tokens into text
        self.create_context()
        self.started = True

    def accept(self, token, context_mb):
        """Adds a token to the answer and returns the reply to send."""
        self.completion_tokens += 1
        if token in self.tokenizer.eos_token_ids:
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

    def final_reply(self):
        """The reply that ends this generation, or None if there is more to do."""
        if self.id in cancelled_ids:
            return self.done_reply("cancelled")
        if self.finish_reason:
            return self.done_reply(self.finish_reason)
        return None

    def evict(self):
        """Returns False if saving failed. The context then stays in memory."""
        if self.evicted:
            return True
        try:
            os.makedirs(own_folder, exist_ok=True)
            self.save_context()
        except Exception as error:  # for example, the disk is full
            print(f"Could not save a context: {error}", file=sys.stderr)
            self.delete_file()
            return False
        self.evicted = True
        self.context = None
        return True

    def load(self):
        """Undoes evict()."""
        if not self.evicted:
            return
        self.load_context()
        self.delete_file()

    def delete_file(self):
        self.evicted = False
        if os.path.exists(self.file):
            os.remove(self.file)


def error_reply(error):
    return {
        "type": "error",
        "message": str(error) or type(error).__name__,
        "invalidRequest": isinstance(error, InvalidRequest),
    }


def serve(create, produce, forget=lambda finished: None, keep_ready=lambda ready: None):
    """Handles requests until Orcasm closes our input.

    `produce` takes one step with each of the given generations and yields
    (generation, reply) pairs. `forget` frees what finished ones still use.
    `keep_ready` is told whether any generation is open.
    """
    send(type="ready", id=0)
    generations = {}
    while True:
        request = requests.get()
        if request["type"] == "start":
            if not generations:
                keep_ready(True)
            generations[request["id"]] = create(request)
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
                forget(finished)
                if not generations:
                    keep_ready(False)
            del finished, generation  # or their contexts would stay in memory
