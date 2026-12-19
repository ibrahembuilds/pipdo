# Pipdo Companion for macOS and Linux

This read-only edition answers questions and explains steps from a screenshot you select. It cannot control your desktop, listen to voice, or register global shortcuts.

1. Install Python 3.9+ and [Ollama](https://ollama.com/) with a local vision model, for example `ollama pull gemma3:4b`. Start Ollama.
2. Extract the archive. Open Terminal in the extracted folder and run `python3 pipdo.py`. No pip install is needed.
3. Choose your installed vision model and an image. Ask a question or request steps. Only share screenshots you want your selected model to process.
4. Press Ctrl+C in Terminal when finished. Keep the local session link private.

The companion does not store the screenshot or conversation on disk. The model service has its own settings and logging. The Python server binds to localhost and does not perform desktop actions.
