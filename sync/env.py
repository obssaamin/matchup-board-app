"""Read the project's .env file, so local runs see the same settings as `npm run dev`."""
import os
from pathlib import Path


def load_env(path: Path = Path(__file__).resolve().parent.parent / '.env') -> None:
    """Set variables from .env that are not already set (real environment variables win)."""
    if not path.exists():
        return
    for line in path.read_text(encoding='utf-8-sig').splitlines():
        key, sep, value = line.strip().removeprefix('export ').partition('=')
        if not sep or key.startswith('#'):
            continue
        key, value = key.strip(), value.strip()
        if len(value) > 1 and value[0] == value[-1] and value[0] in '"\'':
            value = value[1:-1]
        if not os.environ.get(key):
            os.environ[key] = value
