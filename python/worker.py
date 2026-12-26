"""Runs one MLX model for Orcasm. Started by src/engines/worker-process.ts.

Reads one JSON message per line from standard input:
    {"type": "start", "id": 1, "messages": [...], "maxTokens": 100,
     "temperature": 0.7, "topP": 1}
    {"type": "next", "id": 1}       produce one more token
    {"type": "cancel", "id": 1}     make the following "next" the last one

Writes one JSON message per line to standard output:
    {"type": "ready", "id": 0}      once, after loading
and exactly one of these for every "next":
    {"type": "token", "id": 1, "text": "..."}
    {"type": "done", "id": 1, "reason": "stop", "promptTokens": 9,
     "completionTokens": 5}
    {"type": "error", "id": 1, "message": "...", "invalidRequest": false}

Several generations can be open at once. One that receives no "next" is paused:
it uses no computing power, but its context stays in memory.
"""

import json
import os
import queue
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

requests = queue.Queue()
cancelled_ids = set()


class Cancelled(Exception):
    pass


class InvalidRequest(Exception):
    pass


def send(**message):
    messages_out.write(json.dumps(message) + "\n")
    messages_out.flush()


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
    os._exit(0)


def generate(model, tokenizer, context_length, request):
    """Yields messages. Does no work until the first one is asked for."""
    def stop_if_cancelled(*_):
        if request["id"] in cancelled_ids:
            raise Cancelled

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

    completion_tokens = 0
    responses = stream_generate(
        model,
        tokenizer,
        prompt,
        max_tokens=min(request["maxTokens"], space_left),
        sampler=make_sampler(temp=request["temperature"], top_p=request["topP"]),
        # Called between chunks while a long prompt is being read.
        prompt_progress_callback=stop_if_cancelled,
    )
    try:
        for response in responses:
            stop_if_cancelled()
            completion_tokens = response.generation_tokens
            if response.text:
                yield {"type": "token", "text": response.text}
                stop_if_cancelled()  # it may have been paused for a while
        reason = response.finish_reason
    except Cancelled:
        reason = "cancelled"
    finally:
        responses.close()

    yield {
        "type": "done",
        "reason": reason,
        "promptTokens": len(prompt),
        "completionTokens": completion_tokens,
    }


# Started before loading, so that we can also be closed while loading.
threading.Thread(target=read_input, daemon=True).start()

model_name = sys.argv[1]
try:
    from mlx_lm import load, stream_generate
    from mlx_lm.sample_utils import make_sampler

    model, tokenizer, config = load(model_name, return_config=True)
except Exception as error:
    send(
        type="error",
        id=0,
        message=f"Could not load the model {model_name}. "
        f"Is it downloaded? ({type(error).__name__}: {error})",
    )
    # Not sys.exit(): its cleanup crashes Python while the other thread is
    # still reading our input.
    os._exit(1)

context_length = config.get("max_position_embeddings", 4096)
send(type="ready", id=0)

generations = {}

while True:
    request = requests.get()
    id = request["id"]
    if request["type"] == "start":
        generations[id] = generate(model, tokenizer, context_length, request)
        continue
    try:
        reply = next(generations[id])
    except Exception as error:
        reply = {
            "type": "error",
            "message": str(error) or type(error).__name__,
            "invalidRequest": isinstance(error, InvalidRequest),
        }
    if reply["type"] != "token":
        del generations[id]  # frees the memory of its context
        cancelled_ids.discard(id)
    send(id=id, **reply)
