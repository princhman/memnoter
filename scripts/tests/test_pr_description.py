import importlib.util
import io
from contextlib import redirect_stdout
import json
import os
from pathlib import Path
import subprocess
import unittest
from unittest.mock import patch

spec = importlib.util.spec_from_file_location(
    'check_pr_description', Path(__file__).resolve().parents[1] / 'ci' / 'check-pr-description.py')
check = importlib.util.module_from_spec(spec)
spec.loader.exec_module(check)

GOOD = """## Linear issue

Fixes PRI-12
Refs PRI-13

Acceptance: Tab moves to the next answer field on Mac.
Evidence: L2 recording of the desktop app on the Mac.
"""


class Description(unittest.TestCase):
    def test_complete_description_passes(self):
        self.assertEqual(check.problems(GOOD), [])

    def test_untouched_template_fails_every_rule(self):
        template = (Path(__file__).resolve().parents[2] / '.github' / 'pull_request_template.md').read_text()
        self.assertEqual(len(check.problems(template)), 3)

    def test_evidence_needs_a_level(self):
        body = GOOD.replace('Evidence: L2 recording', 'Evidence: installed on the iPad')
        self.assertEqual(len(check.problems(body)), 1)
        self.assertEqual(len(check.problems(GOOD.replace('L2 recording', 'L4 recording'))), 1)

    def test_only_closing_keywords_count(self):
        self.assertEqual(check.fixed_issues(GOOD + '\nCloses pri-7\n'), ['PRI-7', 'PRI-12'])

    def test_fenced_examples_are_ignored(self):
        example = GOOD + '\nFixes PRI-\nCloses PRI-7\nResolved PRI-8\n'
        for marker in ('`', '~'):
            for length in (3, 5):
                for indent in range(4):
                    for info in ('', 'python example'):
                        with self.subTest(marker=marker, length=length, indent=indent, info=info):
                            fence = marker * length
                            body = (' ' * indent + fence + info + '\n' + example
                                    + ' ' * indent + fence + '\t\n')
                            self.assertEqual(check.problems(body), check.problems(''))
                            self.assertEqual(check.fixed_issues(body), [])
                            self.assertEqual(check.problems(body + GOOD), [])
                            self.assertEqual(check.fixed_issues(body + GOOD), ['PRI-12'])

    def test_invalid_fence_closers_leave_examples_hidden(self):
        for marker, wrong in (('`', '~'), ('~', '`')):
            for closer in (marker * 3, wrong * 4, '    ' + marker * 4,
                           marker * 4 + ' python'):
                with self.subTest(marker=marker, closer=closer):
                    body = marker * 4 + '\n' + closer + '\n' + GOOD
                    self.assertEqual(check.problems(body), check.problems(''))
                    self.assertEqual(check.fixed_issues(body), [])
                    body += marker * 5 + '\n' + GOOD
                    self.assertEqual(check.problems(body), [])
                    self.assertEqual(check.fixed_issues(body), ['PRI-12'])

    def test_unclosed_fences_extend_to_end_of_body(self):
        for opener in ('```', '~~~python', '   ````` example'):
            with self.subTest(opener=opener):
                body = opener + '\n' + GOOD
                self.assertEqual(check.problems(body), check.problems(''))
                self.assertEqual(check.fixed_issues(body), [])
                self.assertEqual(check.problems(GOOD + opener), [])
                self.assertEqual(check.fixed_issues(GOOD + opener), ['PRI-12'])

    def test_short_and_four_space_indented_markers_are_not_fences(self):
        for markers in ('``', '~~', '    ```', '    ~~~'):
            with self.subTest(markers=markers):
                body = markers + '\n' + GOOD + markers + '\n'
                self.assertEqual(check.problems(body), [])
                self.assertEqual(check.fixed_issues(body), ['PRI-12'])

    def test_fenced_invalid_evidence_does_not_shadow_prose(self):
        body = '```\nEvidence: L9 example\nFixes PRI-\n```\n' + GOOD
        self.assertEqual(check.problems(body), [])

    def test_closing_fence_at_end_and_windows_line_endings(self):
        for newline in ('\n', '\r\n'):
            with self.subTest(newline=newline):
                body = ('~~~text\n' + GOOD + '~~~').replace('\n', newline)
                self.assertEqual(check.problems(body), check.problems(''))
                self.assertEqual(check.fixed_issues(body), [])
                self.assertEqual(check.problems(body + newline + GOOD), [])
                self.assertEqual(check.fixed_issues(body + newline + GOOD), ['PRI-12'])

    def test_fences_cannot_join_unrelated_words_into_a_closing_reference(self):
        body = 'Fixes\n~~~\nexample\n~~~\nPRI-7\n' + GOOD
        self.assertEqual(check.fixed_issues(body), ['PRI-12'])

    def test_html_comments_remain_excluded(self):
        body = '<!--\n```\n' + GOOD + '\nFixes PRI-\n-->\n'
        self.assertEqual(check.problems(body), check.problems(''))
        self.assertEqual(check.fixed_issues(body), [])
        self.assertEqual(check.problems(body + GOOD), [])
        self.assertEqual(check.fixed_issues(body + GOOD), ['PRI-12'])
        self.assertEqual(check.strip_comments('before<!-- hidden -->after'), 'beforeafter')

    def test_comment_delimiters_in_code_do_not_hide_following_prose(self):
        body = '```html\n<!--\n```\n' + GOOD + '\n-->\n'
        self.assertEqual(check.problems(body), [])
        self.assertEqual(check.fixed_issues(body), ['PRI-12'])

    def test_comment_or_non_ascii_suffix_never_closes_a_fence(self):
        live = 'Acceptance: ready\nEvidence: L1 Linux\nFixes PRI-42\n'
        sample = 'Acceptance: sample\nEvidence: L1 sample\nFixes PRI-7\n'
        for suffix in ('<!-- example -->', '\u00a0'):
            with self.subTest(suffix=suffix):
                body = '~~~\n~~~' + suffix + '\n' + sample + '~~~\n' + live
                self.assertEqual(check.problems(body), [])
                self.assertEqual(check.fixed_issues(body), ['PRI-42'])

    def test_waiting_label_blocks_fixes(self):
        labels = {'PRI-12': ['Bug', 'Needs input']}
        found = check.label_problems(['PRI-12'], lambda issue: labels[issue])
        self.assertEqual(len(found), 1)
        self.assertIn('Refs PRI-12', found[0])
        self.assertEqual(check.label_problems(['PRI-12'], lambda issue: ['Bug']), [])


class PullRequestMetadata(unittest.TestCase):
    def run_policy(self, metadata, branch='chore/editor', comments=False, fenced=False):
        marker = '<!-- linear:extension ' + json.dumps(metadata) + ' -->'
        if fenced:
            marker = '```json\n' + marker + '\n```'
        env = {key: value for key, value in os.environ.items() if key != 'LINEAR_API_KEY'}
        body = GOOD.replace('Fixes PRI-12\n', '').replace('Refs PRI-13\n', '')
        env.update(PR_BODY=body if comments else body + marker, PR_HEAD_SHA='a' * 40,
                   PR_BRANCH=branch, PR_COMMENTS=json.dumps([marker] if comments else []))
        return subprocess.run(['python3', str(Path(check.__file__))], env=env,
                              capture_output=True, text=True)

    def metadata(self, **changes):
        plugin = dict(plugin='riskScore', sha='a' * 40, level=2, explanations=['Changes sync validation'])
        plugin.update(changes)
        return dict(version=1, plugins=[plugin])

    def test_current_head_risk_can_be_in_body_or_comment(self):
        for comments in (False, True):
            result = self.run_policy(self.metadata(), comments=comments)
            self.assertEqual(result.returncode, 0, result.stdout + result.stderr)

    def test_missing_stale_or_invalid_metadata_fails(self):
        for changes in (dict(sha='b' * 40), dict(level=0), dict(level=5), dict(level=True),
                        dict(explanations=[]), dict(explanations=[' '])):
            with self.subTest(changes=changes):
                result = self.run_policy(self.metadata(**changes))
                self.assertNotEqual(result.returncode, 0)
                self.assertIn('riskScore metadata', result.stdout)

    def test_issue_branch_cannot_lose_its_issue_reference(self):
        result = self.run_policy(self.metadata(), branch='pri-366-editor')
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('Refs PRI-366', result.stdout)

    def test_documentation_example_does_not_supply_risk_metadata(self):
        result = self.run_policy(self.metadata(), fenced=True)
        self.assertNotEqual(result.returncode, 0)
        self.assertIn('riskScore metadata', result.stdout)


class ReferencedIssueSpec(unittest.TestCase):
    complete = '# Done means\nThe note reopens with its text.\n**First platform:**\nMac\nEvidence required: L1 tests\n## Decisions\n'

    def run_main(self, description, key='fixture'):
        env = {'PR_BODY': GOOD}
        if key:
            env['LINEAR_API_KEY'] = key
        def respond(request, timeout):
            query = json.loads(request.data)['query']
            self.assertRegex(query, r'\bdescription\b')
            return io.BytesIO(json.dumps({'data': {'issue': {
                'description': description, 'labels': {'nodes': []},
            }}}).encode())
        output = io.StringIO()
        with patch.dict(os.environ, env, clear=True), patch.object(check.urllib.request, 'urlopen', side_effect=respond), redirect_stdout(output):
            try:
                check.main()
                return 0, output.getvalue()
            except SystemExit as error:
                return error.code, output.getvalue()

    def test_issue_specs_are_checked_at_the_real_pr_validation_entrypoint(self):
        self.assertEqual(self.run_main(self.complete)[0], 0)
        for description in (None, '```md\n' + self.complete + '```',
                            self.complete.replace('The note reopens with its text.', '```\nexample only\n```'),
                            self.complete.replace('The note reopens with its text.', '')):
            with self.subTest(description=description):
                code, output = self.run_main(description)
                self.assertEqual(code, 1)
                self.assertIn('missing spec sections', output)
        self.assertEqual(self.run_main(self.complete.replace('First platform', 'Target platform'))[0], 1)

    def test_missing_provider_access_cannot_silently_bypass_spec_validation(self):
        code, output = self.run_main(self.complete, key=None)
        self.assertEqual(code, 1)
        self.assertIn('LINEAR_API_KEY is required', output)


if __name__ == '__main__':
    unittest.main()
