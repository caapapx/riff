import hashlib
import json
import os
from pathlib import Path
import sys


def main():
    project = Path(__file__).resolve().parents[2]
    try:
        lock = json.loads((project / '.rsi/lock.json').read_text())
        files = lock['files']
        bundle = hashlib.sha256(json.dumps(files, sort_keys=True, separators=(',', ':')).encode()).hexdigest()
        if not isinstance(files, dict) or lock['package'] != 'rsi' or bundle != lock['bundle_sha256'] or 'rsi' not in files:
            raise ValueError('invalid RSI lock')
        data_home = Path(os.environ.get('XDG_DATA_HOME') or Path.home() / '.local/share')
        source = Path(os.environ.get('RSI_HOME') or data_home / 'rsi/versions' / bundle).expanduser().resolve()
        for name, expected in files.items():
            relative = Path(name)
            path = source / relative
            if relative.is_absolute() or '..' in relative.parts or path.resolve() != path:
                raise ValueError(f'unsafe package path: {name}')
            if not path.is_file():
                raise ValueError(f'locked RSI not installed at {source}; set RSI_HOME to the matching release root')
            if hashlib.sha256(path.read_bytes()).hexdigest() != expected:
                raise ValueError(f'RSI bundle mismatch: {name}')
        os.execv(sys.executable, [sys.executable, '-I', '-B', str(source / 'rsi'), *sys.argv[1:]])
    except (OSError, ValueError, TypeError, KeyError) as exc:
        print(json.dumps({'ok': False, 'error': str(exc)}))
        return 2


if __name__ == '__main__':
    sys.exit(main())
