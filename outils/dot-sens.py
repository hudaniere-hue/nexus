"""Recherche éphémère. Entrée et sortie JSON sur les tubes anonymes de NEXUS, aucun index écrit."""
import json
import os
import pathlib
import sys
import hashlib

os.environ["TOKENIZERS_PARALLELISM"] = "false"
os.environ["OMP_NUM_THREADS"] = "2"
os.environ["OPENBLAS_NUM_THREADS"] = "1"
import numpy as np
from tokenizers import Tokenizer
import onnxruntime as ort

root = pathlib.Path(sys.argv[1])
files = {"model.onnx": "98a01d88b7de996cdea58c32ca71208c09968d143798814b2ea09d3439dc334f",
         "tokenizer.json": "2c3387be76557bd40970cec13153b3bbf80407865484b209e655e5e4729076b8"}
for name, checksum in files.items():
    with (root / name).open("rb") as source:
        if hashlib.file_digest(source, "sha256").hexdigest() != checksum:
            sys.exit(2)

job = json.load(sys.stdin)
opts = ort.SessionOptions()
opts.intra_op_num_threads = 2
opts.inter_op_num_threads = 1
opts.execution_mode = ort.ExecutionMode.ORT_SEQUENTIAL
opts.log_severity_level = 3
engine = ort.InferenceSession(str(root / "model.onnx"), sess_options=opts, providers=["CPUExecutionProvider"])
inputs = {item.name for item in engine.get_inputs()}
tokenizer = Tokenizer.from_file(str(root / "tokenizer.json"))
tokenizer.enable_truncation(max_length=128)
tokenizer.enable_padding(pad_id=1, pad_token="<pad>")


def encode(items):
    values = tokenizer.encode_batch(items)
    mask = np.array([v.attention_mask for v in values], dtype=np.int64)
    tensors = {"input_ids": np.array([v.ids for v in values], dtype=np.int64),
               "attention_mask": mask, "token_type_ids": np.zeros_like(mask)}
    output = engine.run(None, {k: v for k, v in tensors.items() if k in inputs})[0]
    vector = (output * mask[:, :, None]).sum(axis=1) / np.maximum(1, mask.sum(axis=1, keepdims=True))
    return vector / np.maximum(1e-8, np.linalg.norm(vector, axis=1, keepdims=True))


query = encode([job["query"]])[0]
scores = [-1.] * len(job["items"])
# Deux passages qui se recouvrent autour d’une coupure. Seules les similarités sortent.
pieces = []
for i, item in enumerate(job["items"]):
    for start in range(0, len(item), 260):
        part = item[start:start+330].strip()
        if part:
            pieces.append((i, part))
        if start+330 >= len(item):
            break
pieces.sort(key=lambda t: len(t[1]))
for offset in range(0, len(pieces), 16):
    batch = pieces[offset:offset+16]
    similarities = encode([part for _, part in batch]) @ query
    for (i, _), score in zip(batch, similarities):
        scores[i] = max(scores[i], float(score))
print(json.dumps(scores, allow_nan=False))
