import json
import os
from pathlib import Path
import sys


def use_pty_helpers(*modules):
    configured = os.environ.get('PI_TOOL_UI_PTY_DIR')
    if not configured:
        raise SystemExit('请设置 PI_TOOL_UI_PTY_DIR，指向已固定版本的 pi-tool-ui/tests/pty')
    directory = Path(configured).resolve()
    missing = [module for module in modules if not (directory / f'{module}.py').is_file()]
    if missing:
        raise SystemExit(f'PTY 辅助目录 {directory} 缺少模块：{", ".join(missing)}')
    sys.path.insert(0, str(directory))


def record_evidence(filename, report):
    configured = os.environ.get('PI_SUBAGENTS_PTY_EVIDENCE_DIR')
    if configured:
        directory = Path(configured)
        directory.mkdir(parents=True, exist_ok=True)
        (directory / filename).write_text(json.dumps(report, ensure_ascii=False, indent=2) + '\n', encoding='utf-8')
    print(json.dumps(report, ensure_ascii=False))
