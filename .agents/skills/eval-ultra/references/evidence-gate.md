# W5 evidence gate

Load this page to check structured evidence, resume a run, or add an observer. Keep exploration, user intent and the choice of test in the agent conversation. Use the gate when a case has an observable endpoint. A successful gate answers the cases in its contract. The release owner makes the promotion decision.

## Use from a project root

```sh
cli=.agents/skills/eval-ultra/scripts/eval-ultra
python3 "$cli" gate --contract evals/contract.json --json
python3 "$cli" gate --contract evals/contract.json --receipt evidence/run.json --run acceptance
python3 "$cli" next --run acceptance --explain
```

The first command prints `policy_sha256` even when every case is `MISSING`. Give that digest to the approved observer **before** running the case. Repeat `--receipt` to supply multiple attempts. Add `--json` to either command for per-case status, observations, original exit codes, effects and evidence references. Exit 0 means every required endpoint was met, 1 means hold, and 2 means input or storage error. Use `summarize_run.py path/to/report.xml --producer-exit 0` for a single runner summary. Capture the producer's actual exit code in the invoking shell or CI job. When it is unknown, the summary can display counts and records `INCONCLUSIVE_PRODUCER_EXIT` for otherwise green tests.

## Freeze the endpoint

Use project-relative regular files. Set `subject` to the complete Git commit or artifact SHA-256 that the observer will independently check against the running candidate. For dirty inputs use a digest of the actual tested artifact. `evaluator` names the project's approved scorer or its version manifest. Include its transitive code, grading prompt, model version and dataset digest in that manifest when they influence the result. Reference a canonical case in `source`. The gate hashes the whole source file. The fragment locates the case for a reader.

```json
{
  "schema": "eval-ultra-contract/v1",
  "subject": "0123456789abcdef0123456789abcdef01234567",
  "evaluator": "evals/checks/observer.py",
  "cases": [{
    "id": "start", "source": "cases.md#start",
    "endpoint": "The requester sees the next step running",
    "scope": {"env": "staging-build-7", "entry": "web", "actor": "requester-1", "object": "job-2"},
    "required_claim": "L4_observable", "expect": {"next_step": "running"}
  }]
}
```

Use distinct cases for different actors, channels or requested outcomes. Keep environment and entry in every scope. Add object, actor, surface, suite/selector, model, seed, data split or budget when changing it changes what the test proves. Scope matches exactly. Compare `expect` keys by exact scalar type and value. Record a separate case if fixture cleanup or downstream delivery is itself a required outcome. A failed full suite stays on the record when a narrower rerun passes.

## Produce a receipt

Reuse the runner or an independent observer. Emit `schema: eval-ultra-receipt/v1` plus these fields. The example shows producer pseudocode. Supply each variable from the actual run and use the frozen policy computed above.

```python
identity = dict(policy=frozen_digest, subject=running_digest, case=case_id,
                attempt=attempt_id, adapter=profile_adapter, scope=observed_scope,
                exit_code=producer_returncode)

def reference(path):
    return {"path": str(path.relative_to(project_root)),
            "sha256": hashlib.sha256(path.read_bytes()).hexdigest()}

# For JUnit, Playwright JSON or a complete pytest/vitest summary:
receipt = {"schema": "eval-ultra-receipt/v1", **identity, "format": "runner",
           "artifact": reference(runner_output)}

# For a boundary or user-surface observer:
observation = {"schema": "eval-ultra-observation/v1", **identity,
               "facts": measured_fields, "witnesses": raw_references_by_phase}
observation_file.write_text(json.dumps(observation), encoding="utf-8")
receipt = {"schema": "eval-ultra-receipt/v1", **identity, "format": "observation",
           "artifact": reference(observation_file)}
```

Capture raw outputs before extracting scalar observations. Each `witnesses` value has `path` and `sha256`. A trace containing several phases can supply multiple references. A `probe_only` observation requires measured integer `write_delta: 0`. For a read-only native runner, attach a `counter` reference to the receipt. Supply a captured JSON object with `schema: eval-ultra-counter/v1`, the same identity fields, and nonnegative integer `before` and `after` business write counts. A changed counter fails the probe. An unavailable counter leaves its evidence incomplete. Native runner counts can establish a count expectation through L1. A valid observation must also meet the adapter ceiling and every expected fact to establish the endpoint.

| Level | What the observer must supply |
| --- | --- |
| L0/L1 | `static_checked: true`, or `boundary: in_process` and `unit_checked: true`. Native runner counts may establish L1. |
| L2 | `boundary: live` or `isolated_twin`, `preview_observed: true` and a `preview` witness. |
| L3 | Live or declared twin, `persisted: true`, and `execution` and `readback` witnesses for the same operation. |
| L4 | L3 plus `boundary: live`, matching `surface` (`web`, `mobile` or `im`), `surface_driven`, `rendered` and `reload_persisted` all true, integer `diagnostic_errors: 0`, and `surface`, `reload` and `diagnostics` witnesses. |
| L5 | Use the W4 independent clean-trial procedure. The v1 CLI leaves an L5 requirement on hold. |

For writes, include `operation` and `outcome: confirmed|unknown` in receipt and observation. Confirmed writes need an L3 readback naming the `observed_operation`. Use `isolated: true` backed by isolation evidence for an isolated write. Keep the T3 authorization reference and `idempotency_key` in the receipt for a real write. The runner enforces authorization before acting. After an unknown result, submit a `probe_only` observation with the same scope and operation, `reconciles` set to the original attempt ID, and `facts.reconciled_operation` set to the observed operation ID. Read back the original object and record `facts.reconciled_outcome` as `applied` or `not_applied`. The latter settles uncertainty and records a failed operation. Another successful attempt cannot settle that write.

## Resume and route

Use one local owner for a named run. SQLite stores the root, frozen policy, input locations, attempt IDs and receipt digests. The evidence remains in project files. `gate --run` adds references atomically. Identical input is idempotent. Conflicting bytes for the same case and attempt reject the entire import. `next --run` opens the database read-only and rechecks current evidence. Start a new run when the subject, case source, observer, profile or gate implementation changes. Use a project-specific run name with the shared default state file, or `--db <local-path>` to keep separate indexes. The default is `$XDG_STATE_HOME/eval-ultra/runs.sqlite3`, falling back to `~/.local/state/eval-ultra/runs.sqlite3`. Bring redacted receipts **and** their evidence files back from remote runners with their relative paths intact. A named run's receipt deduplication applies to local evidence imports.

Read `next.method`, `next.why` and `next.adapters` to choose a test. A failed attempt goes to W1, a missing persisted state calls for readback, a missing user-surface observation calls for driving and reloading that surface. Tool choices come from the project's configured slots and ceilings. A custom surface observer may declare `surface: web|mobile|im` in its flat adapter entry. Candidate tools still need an environment readiness check. Use the agent to find a suitable observer when the list is empty.

## Add a verifier or evaluate a proposed grader

Project a new verifier's versioned output to the observation format and retain the original trace. Set optional `shadow_adapters` in the frozen contract to an array of configured read-only adapter names. The gate displays shadow results for comparison and excludes them from endpoint decisions. Run a candidate grader on both known good and known bad cases and a separately held-out set. Compare newly solved and previously correct cases lost at the same budget. Promote a changed grader only through an independently approved **new** contract and run. For example, an Inspect adapter can link its sample IDs and retained log bytes. The v1 interface reads local files without invoking external verifiers.

The digest checks file identity. The producer supplies the interpretation of raw evidence, scope, deployed revision and exit code. Protect the observer and its artifacts independently of the candidate when trust matters. A writer with control of both can fabricate a consistent local record. Place test generation, verifier calibration and release authority in separate execution contexts for an autonomous loop.
