#!/usr/bin/env python3
"""Frozen-interface checks for the Superagent toolkit (feature 107).

These assert the public surface promised in
specs/107-superagent-development/contracts/controller-task-protocol.md, so an
accidental rename or a missing state fails here instead of in a caller.
"""

from __future__ import annotations

import inspect
import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))

import rsi_exec  # noqa: E402
import rsi_portable  # noqa: E402
import rsi_state  # noqa: E402
from rsi_state import StateError, Store  # noqa: E402

STORE_METHODS = (
    "takeover", "heartbeat", "snapshot", "add_task", "claim", "report", "reconcile",
    "task", "record_evidence", "evidence", "mark_ready", "mark_merged", "mark_failed",
    "import_legacy", "write_snapshot",
)


class ContractTest(unittest.TestCase):
    def test_store_public_methods_exist(self):
        for name in STORE_METHODS:
            self.assertTrue(callable(getattr(Store, name, None)), f"Store.{name} missing")

    def test_task_states_match_the_contract(self):
        self.assertEqual(
            set(rsi_state.TASK_STATES),
            {"queued", "running", "verifying", "ready", "merged",
             "blocked", "failed", "interrupted"},
        )

    def test_executor_and_portable_surfaces(self):
        self.assertTrue(callable(rsi_exec.verify))
        self.assertTrue(callable(rsi_exec.integrate))
        self.assertTrue(callable(rsi_portable.install))
        self.assertEqual(
            list(inspect.signature(rsi_exec.integrate).parameters)[:3],
            ["store", "token", "task_ids"],
        )

    def test_state_error_is_the_single_failure_type(self):
        self.assertTrue(issubclass(StateError, Exception))

    def test_executor_never_spawns_a_model(self):
        source = inspect.getsource(rsi_exec)
        self.assertNotIn("claude ", source)
        self.assertNotIn("anthropic", source.lower())


if __name__ == "__main__":
    unittest.main(verbosity=2)
