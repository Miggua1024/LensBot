from __future__ import annotations

import os
import sys
from pathlib import Path


def main() -> None:
    src = str(Path(__file__).resolve().parent / "src")
    if src not in sys.path:
        sys.path.insert(0, src)

    from agent.llm import DEFAULT_OPENAI_MODEL

    os.environ["LENSBOT_OPENAI_MODEL"] = DEFAULT_OPENAI_MODEL
    from ui.gui import run_server

    run_server()


if __name__ == "__main__":
    main()
