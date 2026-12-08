# Server-side AI model

| Folder | Model | Used for | Licence |
|---|---|---|---|
| `all-MiniLM-L6-v2/` | Sentence-BERT `all-MiniLM-L6-v2` (Reimers & Gurevych), int8 ONNX export (`model_quantized.onnx`) and its WordPiece vocabulary (`vocab.txt`) | AI duplicate-question detection: 384-d sentence embeddings, compared by cosine similarity | Apache-2.0 |

The files are vendored so the API never downloads anything at runtime and question text never
leaves the server. They run on `onnxruntime-node` (CPU) through `src/lib/embeddings.ts`, which
also implements the BERT uncased WordPiece tokenizer.

Provenance and checks:

- `sha256(model_quantized.onnx) = afdb6f1a0e45b715d0bb9b11772f032c399babd23bfc31fed1c170afc848bdb1`,
  the Xenova/all-MiniLM-L6-v2 `onnx/model_quantized.onnx` export (two independent redistributions carry the same hash).
- `test/duplicates.test.ts` checks that the tokenizer produces exactly the Hugging Face token ids
  (`test/fixtures/tokenizer-reference.json`), and the embeddings were checked against a Python
  onnxruntime + `tokenizers` reference (cosine ≥ 0.996 on every test sentence).

To re-download from the official source on a machine with internet access:
`https://huggingface.co/Xenova/all-MiniLM-L6-v2/resolve/main/onnx/model_quantized.onnx` and
`https://huggingface.co/sentence-transformers/all-MiniLM-L6-v2/resolve/main/vocab.txt`.
