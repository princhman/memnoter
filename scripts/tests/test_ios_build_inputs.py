"""Run native build/install entry points against disposable toolchain outputs."""
import os
from pathlib import Path
import shutil
import subprocess
import tempfile
import unittest

SOURCE = Path(__file__).resolve().parents[2]


class IOSBuildInputs(unittest.TestCase):
    def setUp(self):
        self.temp = tempfile.TemporaryDirectory()
        self.addCleanup(self.temp.cleanup)
        self.root = Path(self.temp.name)
        (self.root / 'scripts').mkdir()
        for name in ('ios-build-inputs.py', 'ios-install.sh', 'build-ios-core.sh', 'build-ios-web.sh', 'with-build-slot.py'):
            shutil.copy2(SOURCE / 'scripts' / name, self.root / 'scripts' / name)
        for name, text in {
            '.gitignore': '/target/\n/apps/ios/build*/\n/apps/ios/*.xcodeproj/\n/apps/ios/Version.xcconfig\n/apps/ios/MemnoterCore/Sources/\n/apps/ios/MemnoterCore/*.xcframework/\n/apps/ios/Resources/Web/\n/apps/shared-ui/dist/\n/bin/\ncommands\n',
            'Cargo.toml': '[workspace]\n', 'Cargo.lock': 'version = 4\n',
            'crates/core/src/lib.rs': 'original core',
            'apps/ios/Sources/View.swift': 'original native',
            'apps/ios/project.yml': 'name: Memnoter',
            'apps/shared-ui/src/editor.ts': 'original editor',
            'scripts/generate-bridge-protocol.mjs': '',
        }.items():
            path = self.root / name
            path.parent.mkdir(parents=True, exist_ok=True)
            path.write_text(text)
        subprocess.run(['git', 'init', '-q'], cwd=self.root, check=True)
        subprocess.run(['git', 'add', '.'], cwd=self.root, check=True)
        subprocess.run(['git', '-c', 'commit.gpgsign=false', '-c', 'user.name=Build Test',
                        '-c', 'user.email=build@example.test', 'commit', '-qm', 'fixture'],
                       cwd=self.root, check=True)
        self.bin = self.root / 'bin'
        self.bin.mkdir()
        tool = self.bin / 'tool.py'
        tool.write_text('''#!/usr/bin/env python3
from pathlib import Path
import os,sys
r=Path.cwd(); name=Path(sys.argv[0]).name;args=sys.argv[1:]
with (r/'commands').open('a') as f:f.write(name+' '+' '.join(args)+'\\n')
if name=='cargo':
    if args[0]=='run':
        p=r/'target/ios-bindings';p.mkdir(parents=True,exist_ok=True)
        (p/'memnoter_ffi.swift').write_text('bindings')
        (p/'memnoter_ffiFFI.modulemap').write_text('module')
elif name=='xcodebuild':
    if '-create-xcframework' in args:
        p=Path(args[args.index('-output')+1]);p.mkdir(parents=True)
        (p/'Info.plist').write_text('framework');(p/'core.a').write_text('compiled core')
        if os.environ.get('MUTATE_CORE')=='1':(r/'crates/core/src/lib.rs').write_text('edit while compiling')
    elif os.environ.get('MUTATE_NATIVE')=='1':(r/'apps/ios/Sources/View.swift').write_text('edit while compiling')
elif name=='pnpm':
    p=r/'apps/shared-ui/dist/ios';p.mkdir(parents=True,exist_ok=True)
    (p/'editor.html').write_text('<html>editor</html>')
    if os.environ.get('MUTATE_WEB')=='1':(r/'apps/shared-ui/src/editor.ts').write_text('edit while compiling')
elif name=='rsync':
    import shutil
    shutil.copytree(args[-2],args[-1],dirs_exist_ok=True)
elif name=='xcrun' and args[:3]==['devicectl','list','devices']:
    print('00008101-0013399E0CD8001E')
''')
        tool.chmod(0o755)
        for name in ('cargo', 'xcodebuild', 'xcodegen', 'pnpm', 'node', 'rsync', 'xcrun'):
            (self.bin / name).symlink_to(tool.name)
        self.env = {**os.environ, 'PATH': str(self.bin) + os.pathsep + os.environ['PATH']}
        self.env.pop('MEMNOTER_ALLOW_DIRTY_BUILD', None)

    def commit_sources(self):
        subprocess.run(['git', 'add', '.'], cwd=self.root, check=True)
        subprocess.run(['git', '-c', 'commit.gpgsign=false', '-c', 'user.name=Build Test',
                        '-c', 'user.email=build@example.test', 'commit', '--allow-empty', '-qm', 'input snapshot'],
                       cwd=self.root, check=True)

    def run_script(self, name, *args, ok=True, **environment):
        command = ['python3' if name.endswith('.py') else 'bash', 'scripts/' + name, *args]
        result = subprocess.run(command, cwd=self.root, env={**self.env, **environment},
                                text=True, capture_output=True)
        if ok:
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)
        else:
            self.assertNotEqual(result.returncode, 0, result.stdout + result.stderr)
        return result

    def commands(self):
        return (self.root / 'commands').read_text()

    def test_install_rebuilds_changed_core_and_refuses_tampered_artifacts(self):
        self.run_script('ios-install.sh')
        first = self.commands().count('xcodebuild -create-xcframework')
        self.assertEqual(first, 1)
        self.run_script('ios-install.sh')
        self.assertEqual(self.commands().count('xcodebuild -create-xcframework'), first)
        core = self.root / 'crates/core/src/lib.rs'
        stat = core.stat()
        core.write_text('changed core')
        os.utime(core, ns=(stat.st_atime_ns, stat.st_mtime_ns))
        self.commit_sources()
        self.run_script('ios-install.sh')
        self.assertEqual(self.commands().count('xcodebuild -create-xcframework'), first + 1)
        binary = self.root / 'apps/ios/MemnoterCore/MemnoterFFI.xcframework/core.a'
        binary.write_text('stale binary copied from elsewhere')
        self.run_script('ios-install.sh')
        self.assertEqual(self.commands().count('xcodebuild -create-xcframework'), first + 2)
        self.assertEqual(binary.read_text(), 'compiled core')
        self.run_script('ios-install.sh', '--core')
        self.assertEqual(self.commands().count('xcodebuild -create-xcframework'), first + 3)

    def test_install_never_publishes_a_build_with_mutating_inputs(self):
        for environment in ('MUTATE_CORE', 'MUTATE_WEB', 'MUTATE_NATIVE'):
            with self.subTest(environment=environment):
                self.commit_sources()
                before = self.commands().count('device install app') if (self.root / 'commands').exists() else 0
                self.run_script('ios-install.sh', '--core', ok=False, **{environment: '1'})
                self.assertEqual(self.commands().count('device install app'), before)

    def test_core_receipt_is_invalid_if_generated_bindings_are_missing(self):
        self.run_script('build-ios-core.sh')
        self.run_script('ios-build-inputs.py', 'check', 'core')
        (self.root / 'apps/ios/MemnoterCore/Sources/MemnoterCore/memnoter_ffi.swift').unlink()
        self.run_script('ios-build-inputs.py', 'check', 'core', ok=False)

    def test_generated_products_cannot_be_force_added_to_source_control(self):
        self.run_script('ios-build-inputs.py', 'check-generated')
        generated = self.root / 'apps/ios/Resources/Web/editor.html'
        generated.parent.mkdir(parents=True)
        generated.write_text('compiled editor')
        subprocess.run(['git', 'add', '--force', str(generated)], cwd=self.root, check=True)
        failure = self.run_script('ios-build-inputs.py', 'check-generated', ok=False)
        self.assertIn('Resources/Web/editor.html', failure.stderr)

    def test_device_installer_rejects_dirty_sources_unless_explicitly_opted_in(self):
        self.run_script('ios-install.sh')
        before = self.commands().count('device install app')
        (self.root / 'apps/ios/Sources/View.swift').write_text('unfinished change')
        rejected = self.run_script('ios-install.sh', ok=False)
        self.assertIn('clean named commit', rejected.stderr)
        self.assertEqual(self.commands().count('device install app'), before)
        self.run_script('ios-install.sh', MEMNOTER_ALLOW_DIRTY_BUILD='1')
        self.assertGreater(self.commands().count('device install app'), before)


if __name__ == '__main__':
    unittest.main()
