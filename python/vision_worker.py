"""Runs a model that can see images, on the GPU with mlx-vlm. See worker_base.py
for the messages. Generations take turns, because images cannot be batched."""

import base64
import io

import worker_base
from worker_base import BaseGeneration, error_reply

# Some models keep notes about the images of one prompt in themselves, instead
# of in the context. Generations that take turns must not share them.
SHARED_NOTES = ("_rope_deltas", "_position_ids")


class Generation(BaseGeneration):
    """Its context is a list with one entry per layer."""

    file_type = ".safetensors"

    def encode(self):
        messages, images = [], []
        for message in self.request["messages"]:
            own = [open_image(data) for data in message.get("images", [])]
            images += own
            content = message["content"]
            if own:  # images go first, as these models were trained with that
                content = [*label_images(len(own)), {"type": "text", "text": content}]
            messages.append({"role": message["role"], "content": content})
        prompt = processor.apply_chat_template(
            messages, add_generation_prompt=True, tokenize=False
        )
        self.inputs = prepare_inputs(processor, images=images or None, prompts=[prompt])
        return self.inputs["input_ids"][0].tolist()

    def create_context(self):
        inputs = self.inputs
        del self.inputs  # images need much memory, so do not keep them
        self.context = make_prompt_cache(model.language_model)
        self.notes = {name: None for name in SHARED_NOTES}
        request = self.request
        self.tokens = generate_step(
            inputs.pop("input_ids"),
            model,
            inputs.pop("pixel_values", None),
            inputs.pop("attention_mask", None),
            # We count ourselves. The step after the last one would be wasted.
            max_tokens=-1,
            sampler=make_sampler(temp=request["temperature"], top_p=request["topP"]),
            prompt_cache=self.context,
            **inputs,
        )
        self.unread = []
        self.written = []

    def step(self):
        language_model = model.language_model
        for name, value in self.notes.items():
            if hasattr(language_model, name):
                setattr(language_model, name, value)
        token, _ = next(self.tokens)
        self.notes = {name: getattr(language_model, name, None) for name in SHARED_NOTES}
        size = sum(layer.nbytes for layer in self.context) / 1e6
        reply = self.accept(token, size)
        self.written.append(token)
        if not self.finish_reason and is_looping(self.written):
            self.finish_reason = "stop"
        return reply

    def evict(self):
        succeeded = super().evict()
        mx.clear_cache()  # give the memory back to macOS
        return succeeded

    # The running generation holds on to the same list of layers, so we empty
    # and refill the layers, instead of replacing them.
    def save_context(self):
        if not all(type(layer) is KVCache for layer in self.context):
            raise ValueError("this kind of context cannot be saved")
        mx.synchronize()  # the next token may still be in progress
        arrays = {}
        for number, layer in enumerate(self.context):
            # The layers reserve more space than they use.
            arrays[f"{number}.keys"] = layer.keys[..., : layer.offset, :]
            arrays[f"{number}.values"] = layer.values[..., : layer.offset, :]
        mx.save_safetensors(self.file, arrays)
        self.layers = self.context
        for layer in self.layers:
            layer.keys = layer.values = None

    def load_context(self):
        arrays = mx.load(self.file)
        mx.eval(arrays)  # read it now
        for number, layer in enumerate(self.layers):
            layer.keys = arrays[f"{number}.keys"]
            layer.values = arrays[f"{number}.values"]
        self.context = self.layers


def is_looping(tokens, times=4, shortest=20, longest=250):
    """Small models that see sometimes repeat the same sentences forever. We do
    not use a penalty for repeated words: in our tests, it made answers wrong."""
    if len(tokens) % 16:  # no need to look every time
        return False
    for length in range(shortest, min(longest, len(tokens) // times) + 1):
        # Equal to itself, moved by one length: then every part is the same.
        if tokens[-1] == tokens[-1 - length]:
            end = tokens[-length * times :]
            if end[length:] == end[:-length]:
                return True
    return False


def label_images(count):
    """The text refers to images by their number. Without these labels, a model
    can hardly tell the moments of a video apart."""
    for number in range(1, count + 1):
        if count > 1:
            yield {"type": "text", "text": f"Image {number}:"}
        yield {"type": "image"}


def open_image(data):
    return Image.open(io.BytesIO(base64.b64decode(data))).convert("RGB")


def produce(selected):
    """Takes one step with each generation. Yields (generation, reply) pairs."""
    for generation in selected:
        reply = generation.final_reply()
        if not reply:
            try:
                generation.load()
                if not generation.started:
                    generation.start()
                reply = generation.step()
            except Exception as error:
                reply = error_reply(error)
        yield generation, reply


worker_base.begin()
try:
    import mlx.core as mx
    from mlx_lm.models.cache import KVCache, make_prompt_cache
    from mlx_lm.sample_utils import make_sampler
    from mlx_lm.tokenizer_utils import load as load_tokenizer
    from mlx_vlm.generate import generate_step
    from mlx_vlm.utils import get_model_path, load, prepare_inputs
    from PIL import Image

    model, processor = load(worker_base.model_name)
    folder = get_model_path(worker_base.model_name)
except Exception as error:
    worker_base.fail_to_load(error)

try:
    tokenizer = load_tokenizer(folder)
    config = model.config.to_dict() if hasattr(model.config, "to_dict") else vars(model.config)
except Exception as error:
    worker_base.fail_to_load(error)
text_config = config.get("text_config") or {}
if not isinstance(text_config, dict):
    text_config = vars(text_config)
BaseGeneration.tokenizer = tokenizer
BaseGeneration.context_length = text_config.get(
    "max_position_embeddings", config.get("max_position_embeddings", 4096)
)


def keep_model_ready(ready):
    """While we generate, macOS may not compress or move the model's memory."""
    limit = mx.device_info()["max_recommended_working_set_size"] if ready else 0
    mx.synchronize()
    mx.set_wired_limit(limit)


worker_base.serve(Generation, produce, keep_ready=keep_model_ready)
