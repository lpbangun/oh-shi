"""Writes lib/search-guide-vectors.json from lib/search-guide.json. Run it after each change of the guide.

The numbers come from BAAI/bge-small-en-v1.5, the same open model that Workers AI
runs for the live search, so this costs nothing. Give the folder that holds
tokenizer.json and onnx/model.onnx:

    pip install onnxruntime tokenizers numpy
    python3 scripts/search-guide/build.py <model folder>
"""
import base64, hashlib, json, pathlib, sys

import numpy as np
import onnxruntime
from tokenizers import Tokenizer

ROOT = pathlib.Path(__file__).resolve().parents[2]
QUERY_PREFIX = "Represent this sentence for searching relevant passages: "
model = pathlib.Path(sys.argv[1])
session = onnxruntime.InferenceSession(str(model / "onnx" / "model.onnx"))
tokenizer = Tokenizer.from_file(str(model / "tokenizer.json"))
tokenizer.enable_truncation(512)
names = {item.name for item in session.get_inputs()}


def unit(vector):
    return vector / np.linalg.norm(vector)


def embed(text):
    encoded = tokenizer.encode(text)
    inputs = {"input_ids": encoded.ids, "attention_mask": encoded.attention_mask, "token_type_ids": encoded.type_ids}
    output = session.run(None, {name: np.array([value], dtype=np.int64) for name, value in inputs.items() if name in names})
    return unit(output[0][0, 0])


def pack(vector):
    return base64.b64encode(np.round(unit(vector) * 127).astype(np.int8).tobytes()).decode()


source = (ROOT / "lib" / "search-guide.json").read_bytes()
guide = json.loads(source)
roles = [embed(f"{', '.join(role['titles'])}: {role['about']}") + embed(role["about"]) for role in guide["roles"]]
out = {
    "guide": hashlib.sha256(source).hexdigest(),
    "roles": [pack(vector) for vector in roles],
    "topics": [pack(embed(topic)) for topic in guide["topics"]],
    "topicCompanies": [pack(embed(f"{QUERY_PREFIX}a company in {topic}")) for topic in guide["topics"]],
}
(ROOT / "lib" / "search-guide-vectors.json").write_text(json.dumps(out, indent=0) + "\n")
