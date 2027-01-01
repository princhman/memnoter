"""Exercise policy against real tracked files, branches and released Git objects."""
import copy
import json
from pathlib import Path
import subprocess
import tempfile
import unittest

ROOT = Path(__file__).resolve().parents[2]
POLICY = ROOT / 'scripts/ci/check-repository-policy.py'
CONTRACT = 'apps/sync/test/fixtures/protocol.json'


class RepositoryPolicy(unittest.TestCase):
    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.root = Path(self.tmp.name)
        self.released = json.loads((ROOT / CONTRACT).read_text())
        self.released.pop('ownershipMovesVersion', None)
        self.released.pop('capabilities', None)
        self.released['paths'].pop('capabilities', None)
        self.write(self.released)
        self.git('init', '-q')
        self.git('add', '.')
        self.git('commit', '-qm', 'release\n\nRefs PRI-366')
        self.git('tag', 'v1.0.0')

    def git(self, *args):
        return subprocess.run(['git', '-c', 'commit.gpgsign=false', '-c', 'user.name=Policy Test',
                               '-c', 'user.email=policy@example.test', *args], cwd=self.root,
                              capture_output=True, text=True, check=True)

    def write(self, contract):
        path = self.root / CONTRACT
        path.parent.mkdir(parents=True, exist_ok=True)
        path.write_text(json.dumps(contract))

    def check(self, branch='chore/policy', ok=True):
        result = subprocess.run(['python3', str(POLICY), '--branch', branch], cwd=self.root,
                                capture_output=True, text=True)
        self.assertEqual(result.returncode == 0, ok, result.stderr)
        return result.stderr

    def test_public_branch_shapes_and_prefix_rejection(self):
        for branch in ('main', 'pri-366-note-import', 'fix/menu', 'feat/cards', 'docs/setup',
                       'batch/2026-12-05-policy', 'release/v1.2.3', 'dependabot/npm_and_yarn/x-2.0'):
            with self.subTest(branch=branch):
                self.check(branch)
        for branch in ('novvladkyiv/pri-366-note-import', 'novvladkyiv/mem-175-conversations',
                       'codex/menu', 't3-menu', 'PRI-366-menu', 'MEM-175-conversations', 'random'):
            with self.subTest(branch=branch):
                self.assertIn('Branch must use', self.check(branch, ok=False))

    def test_released_client_survives_additive_new_protocol(self):
        current = copy.deepcopy(self.released)
        current['version'] += 1
        current['paths']['optionalFeature'] = '/v1/optional-feature'
        current['clientFrames'].append('optional-feature')
        self.write(current)
        self.check()
        current['oldestVersion'] = current['version']
        self.write(current)
        self.assertIn('latest released client', self.check(ok=False))

    def test_new_release_cannot_silently_drop_an_older_client(self):
        released = copy.deepcopy(self.released)
        released['version'] += 1
        self.write(released)
        self.git('commit', '-am', 'Add a protocol version')
        self.git('tag', 'v1.1.0')
        released['oldestVersion'] = released['version']
        self.write(released)
        self.assertIn('protocol floor', self.check(ok=False))

    def test_removed_endpoint_frame_and_reduced_limit_fail(self):
        changes = [('paths', lambda value: value.pop('sync')),
                   ('clientFrames', lambda value: value.remove('hello'))]
        for field, change in changes:
            current = copy.deepcopy(self.released)
            current['version'] += 1
            change(current[field])
            self.write(current)
            self.check(ok=False)
        current = copy.deepcopy(self.released)
        current['MAX_FRAME_BYTES'] -= 1
        self.write(current)
        self.assertIn('request limit', self.check(ok=False))

    def test_wire_additions_require_version_increment(self):
        current = copy.deepcopy(self.released)
        current['paths']['optionalFeature'] = '/v1/new'
        self.write(current)
        self.assertIn('increment version', self.check(ok=False))

    def test_opt_in_protocol_increment_preserves_the_released_baseline(self):
        current = copy.deepcopy(self.released)
        current['paths']['capabilities'] = '/v1/capabilities'
        current['ownershipMovesVersion'] = current['version'] + 1
        self.write(current)
        self.check()
        current['ownershipMovesVersion'] = current['version']
        self.write(current)
        self.assertIn('increment version', self.check(ok=False))
        current['ownershipMovesVersion'] = current['version'] - 1
        self.write(current)
        self.assertIn('at or above version', self.check(ok=False))

    def test_larger_wire_limits_require_version_but_example_changes_do_not(self):
        current = copy.deepcopy(self.released)
        current['blobRef']['id'] = '1' * 32
        self.write(current)
        self.check()
        current['MAX_FRAME_BYTES'] += 1
        self.write(current)
        self.assertIn('increment version', self.check(ok=False))
        current['version'] += 1
        self.write(current)
        self.check()

    def test_force_added_agent_plan_is_rejected(self):
        (self.root / 'plan.md').write_text('temporary plan')
        self.git('add', 'plan.md')
        self.assertIn('must not be tracked', self.check(ok=False))

    def test_issue_branch_must_preserve_its_commit_reference(self):
        self.check('pri-366-editor')
        self.assertIn('Fixes or Refs MEM-366', self.check('mem-366-editor', ok=False))
        self.git('commit', '--allow-empty', '-qm', 'Fix conversations\n\nFixes MEM-175')
        self.check('mem-175-conversations')
        self.assertIn('Fixes or Refs MEM-176', self.check('mem-176-conversations', ok=False))
        self.git('commit', '--allow-empty', '-qm', 'Refs MEM-175-other')
        self.assertIn('Fixes or Refs MEM-175', self.check('mem-175-conversations', ok=False))
        self.git('commit', '--allow-empty', '-qm', 'forgot the issue')
        self.assertIn('commits must preserve', self.check('pri-366-editor', ok=False))


class ReleaseNotes(unittest.TestCase):
    def test_publishable_notes_use_nonlinking_issue_numbers(self):
        script = ROOT / 'scripts/ci/check-release-notes.py'
        for text, ok in [('Fixed card rendering (316).', True), ('## Editor\nFixed selection (12).', True),
                         ('Fixed PRI-316.', False), ('Fixed #316.', False), (' \n', False)]:
            with self.subTest(text=text):
                result = subprocess.run(['python3', str(script), '-'], input=text,
                                        capture_output=True, text=True)
                self.assertEqual(result.returncode == 0, ok, result.stderr)


if __name__ == '__main__':
    unittest.main()
