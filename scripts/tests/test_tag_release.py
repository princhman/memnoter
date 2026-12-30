"""Exercise the release push against a local bare remote."""
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest


class ReleasePush(unittest.TestCase):
    def setUp(self):
        directory = tempfile.TemporaryDirectory()
        self.addCleanup(directory.cleanup)
        self.root = Path(directory.name)
        self.repo = self.root / 'source'
        self.repo.mkdir()
        self.git('init', '-q', '-b', 'main')
        self.git('config', 'user.name', 'Release test')
        self.git('config', 'user.email', 'release@example.test')
        self.git('init', '-q', '--bare', '../remote.git')
        self.git('remote', 'add', 'origin', '../remote.git')
        (self.repo / 'scripts/ci').mkdir(parents=True)
        for name in ('tag-release.sh', 'ci/check-release-notes.py'):
            shutil.copy(Path(__file__).resolve().parents[1] / name, self.repo / 'scripts' / name)
        (self.repo / 'package.json').write_text('{"version":"1.2.3"}')
        (self.repo / 'notes.md').write_text('A test release.\n')
        self.git('add', '.')
        self.git('commit', '-qm', 'Release candidate')
        self.git('push', '-q', 'origin', 'main')

    def git(self, *args):
        return subprocess.check_output(['git', *args], cwd=self.repo, text=True).strip()

    def release(self):
        return subprocess.run(['bash', 'scripts/tag-release.sh', 'v1.2.3', 'notes.md'],
                              cwd=self.repo, capture_output=True, text=True)

    def test_tag_and_production_use_the_same_commit(self):
        result = self.release()
        self.assertEqual(result.returncode, 0, result.stderr)
        for ref in ('refs/tags/v1.2.3^{}', 'refs/heads/production'):
            self.assertEqual(self.git('--git-dir=../remote.git', 'rev-parse', ref), self.git('rev-parse', 'HEAD'))

    def test_rejected_tag_cannot_promote_production(self):
        self.git('push', '-q', 'origin', 'HEAD:refs/tags/v1.2.3', 'HEAD:refs/heads/production')
        previous = self.git('rev-parse', 'HEAD')
        self.git('commit', '-q', '--allow-empty', '-m', 'Next release')
        self.git('push', '-q', 'origin', 'main')
        self.assertNotEqual(self.release().returncode, 0)
        self.assertEqual(self.git('--git-dir=../remote.git', 'rev-parse', 'production'), previous)

    def test_unmerged_commit_cannot_ship(self):
        self.git('commit', '-q', '--allow-empty', '-m', 'Unmerged change')
        self.assertIn('origin/main', self.release().stderr)
        self.assertEqual(self.git('ls-remote', 'origin', 'refs/tags/*', 'refs/heads/production'), '')

    def test_rejected_production_update_cannot_publish_tag(self):
        self.git('commit', '-q', '--allow-empty', '-m', 'Production ahead')
        self.git('push', '-q', 'origin', 'HEAD:refs/heads/production')
        self.git('switch', '-q', '--detach', 'HEAD~1')
        self.assertNotEqual(self.release().returncode, 0)
        self.assertEqual(self.git('ls-remote', 'origin', 'refs/tags/*'), '')
