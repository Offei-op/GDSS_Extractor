# Local Model Files

Place the local Ollama parser model here when using the offline pipeline.

Expected default layout:

```text
models/
  Modelfile
  gemma-4-E4B-it-UD-Q4_K_XL.gguf
```

The GGUF model is intentionally not tracked in Git because it is several gigabytes.
After placing the model in this folder, run:

```text
setup_model.bat
```

or choose the full local pipeline option from:

```text
setup_all.bat
```
