#!/usr/bin/env python3
"""Claude hook adapter. Bounded observations/context; no execution/approval loop."""
from __future__ import annotations

import json
import os
from pathlib import Path
import re
import sys
import uuid

from rsi_continuity import Continuity, digest, safe_text
from rsi_state import StateError


def handle(data, root=None, alias=None):
    if not isinstance(data, dict):
        return {}
    event = data.get('hook_event_name')
    supported={'SessionStart','UserPromptSubmit','PreCompact','Stop','SessionEnd',
               'SubagentStart','SubagentStop','PostToolUseFailure'}
    if event not in supported:
        return {}
    session=str(data.get('session_id') or '')
    if not session:return {}
    prompt=str(data.get('prompt') or '')
    # The Chinese alternative is kept so prompts written in Chinese still resume.
    match=re.search(r'(?:继续\s*rsi\s*任务\s*|\brsi\s+resume\s+)([A-Za-z0-9][A-Za-z0-9_-]{1,63})(?:[。，,\s]|$)',prompt,re.I)
    if match:alias=match.group(1)
    c=Continuity(root or os.environ.get('CLAUDE_PROJECT_DIR') or data.get('cwd') or os.getcwd())
    if not alias:
        try:alias=c.session_alias(session)
        except StateError:pass
    alias=alias or os.environ.get('RSI_TASK_ID')
    if not alias:return {}
    # Missing/uninitialized storage is surfaced, never created by an incidental hook.
    c.record(alias)
    c.bind_session(alias,session)
    if event in ('SessionStart','UserPromptSubmit'):
        # SessionStart observations alone don't consume recovery context: a startup
        # without a prompt is not a verified resumed task.
        c.observe(alias,{'kind':event,'session_id':session,'event_id':event+':'+digest(prompt)})
        if event=='SessionStart' and data.get('source') not in ('compact','resume'):
            return {}
        brief=c.brief(alias)
        # A compact/resume context is a new delivery cycle even at same revision.
        cycle=str(data.get('source'))+':'+uuid.uuid4().hex if event=='SessionStart' else 'initial'
        if c.context_once(alias,session,cycle):
            return {'hookSpecificOutput':{'hookEventName':event,'additionalContext':brief}}
        return {}
    payload={'kind':event,'session_id':session}
    if data.get('agent_id'):payload['agent_id']=data['agent_id']
    if event=='PostToolUseFailure':
        payload.update(tool=data.get('tool_name','unknown'),failure=safe_text(data.get('error','tool failed'),400))
    # No transcript parsing or tool_input/tool_response persistence: these can
    # contain credentials. Model summary is explicitly unverified on restore.
    if event in ('Stop','SubagentStop') and data.get('last_assistant_message'):
        payload['summary']=safe_text(data['last_assistant_message'],900)
    identity=data.get('event_id') or data.get('tool_use_id')
    if not identity and event in ('SubagentStart','SubagentStop'):
        # Claude doesn't supply a per-invocation ID here. Preserve a fresh
        # conservative observation on resume; never treat this as an exit fence.
        identity=str(data.get('agent_id'))+':unversioned:'+uuid.uuid4().hex
    payload['event_id']=event+':'+str(identity or digest(payload))
    result=c.observe(alias,payload)
    if event=='PostToolUseFailure' and result['queued']:
        return {'hookSpecificOutput':{'hookEventName':event,'additionalContext':
            f"RSI candidate {result['signature']} queued due to repeated failure. Find the next safe work point and attribute root cause per AGENTS; pin the failing baseline, change one mechanism at a time, run at most two rounds and verify neighboring examples. First restore to read the candidate; keep unknown when authorization/evidence is insufficient, and never relax boundaries just to pass."}}
    if event=='SubagentStart':
        return {'hookSpecificOutput':{'hookEventName':event,'additionalContext':
            'RSI: stay within the assigned scope and worktree; do not expand authorization on your own. Receipts contain only the conclusion, actual verification and its evidence location, and unverified items/blockers. Never pass a stand-in result off as business acceptance; do not copy large logs.'}}
    return {}


def main():
    try:
        raw=sys.stdin.buffer.read(1_000_001)
        if len(raw)>1_000_000:raise ValueError('hook payload too large')
        result=handle(json.loads(raw))
        if result:print(json.dumps(result,ensure_ascii=False))
    except (ValueError,StateError,OSError) as exc:
        print('RSI continuity observation unavailable: '+safe_text(exc,180),file=sys.stderr)
        # Observation failure isn't permission to write, nor a reason to deny
        # unrelated work. Explicit restore is the recovery fallback.
        return 1
    return 0


if __name__=='__main__':
    raise SystemExit(main())
