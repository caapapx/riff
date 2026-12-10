import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent))
from rsi_setup import setup_tools


class RsiSetupTest(unittest.TestCase):
    def test_check_mode_is_read_only_and_reports_install_commands(self):
        executed = []
        bins = {'rg': '/usr/local/bin/rg', 'npm': '/usr/local/bin/npm', 'uv': '/usr/local/bin/uv'}
        res = setup_tools(
            apply=False,
            which_fn=lambda name: bins.get(name),
            run_fn=lambda cmd: executed.append(cmd) or 0,
        )
        self.assertFalse(res['applied'])
        self.assertFalse(res['auto_update_during_runs'])
        self.assertEqual(executed, [])
        self.assertEqual(res['skipped_installed'], ['rg'])
        by_tool = {t['tool']: t for t in res['tools']}
        self.assertEqual(by_tool['rg']['action'], 'skipped_installed')
        self.assertEqual(by_tool['zg']['action'], 'would_install')
        self.assertEqual(by_tool['zg']['command'], ['npm', 'install', '-g', '@zvec/zvec-grep@latest'])
        self.assertEqual(by_tool['codegraph']['command'], ['npm', 'install', '-g', '@colbymchenry/codegraph@latest'])
        self.assertEqual(by_tool['speckit']['command'], ['uv', 'tool', 'install', 'specify-cli'])
        self.assertIn('./rsi intake', by_tool['speckit']['fallback'])

    def test_apply_installs_only_missing_and_skips_already_installed(self):
        executed = []
        bins = {'rg': '/opt/homebrew/bin/rg', 'npm': '/usr/local/bin/npm', 'uv': '/usr/local/bin/uv'}

        def fake_run(cmd):
            executed.append(cmd)
            if 'specify-cli' in cmd:
                bins['specify'] = '/usr/local/bin/specify'
            if '@colbymchenry/codegraph@latest' in cmd:
                bins['codegraph'] = '/usr/local/bin/codegraph'
            return 0

        res = setup_tools(
            only=['rg,codegraph,speckit'],
            apply=True,
            upgrade=False,
            which_fn=lambda name: bins.get(name),
            run_fn=fake_run,
        )
        self.assertEqual(res['skipped_installed'], ['rg'])
        self.assertEqual(res['installed_now'], ['codegraph', 'speckit'])
        self.assertEqual(res['failed'], [])
        self.assertEqual(len(executed), 2)
        self.assertEqual(executed[0], ['npm', 'install', '-g', '@colbymchenry/codegraph@latest'])
        self.assertEqual(executed[1], ['uv', 'tool', 'install', 'specify-cli'])

    def test_unknown_tool_raises(self):
        with self.assertRaises(ValueError):
            setup_tools(only=['nonexistent'])


if __name__ == '__main__':
    unittest.main()
