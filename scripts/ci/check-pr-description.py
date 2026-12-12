#!/usr/bin/env python3
"""Check live PR policy fields against the pull request template.

Reads PR_BODY. Referenced issues require LINEAR_API_KEY to validate their spec
and reject closing issues that are waiting on investigation or input.
"""
import json
import os
import re
import sys
import urllib.request

BLOCKING_LABELS = {'needs investigation', 'needs input'}
FIXES = re.compile(r'\b(?:fix(?:es|ed)?|close[sd]?|resolve[sd]?)\s+(PRI-\d+)\b', re.IGNORECASE)
RISK = re.compile(r'<!--\s*linear:extension\s+(\{.*?\})\s*-->', re.DOTALL)


def strip_comments(body):
    return re.sub(r'<!--.*?-->', '', body, flags=re.DOTALL)


def _active_prose(body, preserve_comments=False):
    # Consume comments and fences in source order so comment delimiters inside
    # code cannot hide the closing fence or the prose that follows it.
    excluded = re.compile(
        r'<!--.*?-->|^ {0,3}(?P<fence>`{3,}|~{3,})[^\r\n]*(?:\r?\n|$)',
        re.MULTILINE | re.DOTALL)
    prose = []
    offset = 0
    while match := excluded.search(body, offset):
        prose.append(body[offset:match.start()])
        offset = match.end()
        fence = match.group('fence')
        if fence:
            # A block must not join unrelated words into a closing reference.
            prose.append('\n\0\n')
            closing = re.compile(
                r'^ {0,3}' + re.escape(fence[0]) + '{' + str(len(fence))
                + r',}[ \t]*(?:\r?\n|$)', re.MULTILINE)
            end = closing.search(body, offset)
            offset = end.end() if end else len(body)
        elif preserve_comments:
            prose.append(match.group(0))
    prose.append(body[offset:])
    return ''.join(prose)


def problems(body):
    body = _active_prose(body)
    found = []
    acceptance = re.search(r'^Acceptance:[ \t]*(\S.*)$', body, re.MULTILINE)
    if not acceptance:
        found.append('Missing "Acceptance:" line: the outcome this PR delivers, '
                     'from the issue\'s "Done means" or the user\'s words.')
    evidence = re.search(r'^Evidence:[ \t]*(\S.*)$', body, re.MULTILINE)
    if not evidence or not re.match(r'L[1-3]\b', evidence.group(1)):
        found.append('Missing "Evidence: L<1-3> ..." line: the level reached and on which '
                     'platform.')
    if re.search(r'^Fixes PRI-\s*$', body, re.MULTILINE):
        found.append('The template\'s empty "Fixes PRI-" line is still there: fill it in or delete it.')
    return found


def fixed_issues(body):
    return sorted(set(m.upper() for m in FIXES.findall(_active_prose(body))), key=lambda i: int(i[4:]))


def risk_problems(documents, head):
    for document in documents:
        for match in RISK.finditer(_active_prose(document, preserve_comments=True)):
            try:
                data = json.loads(match.group(1))
            except json.JSONDecodeError:
                continue
            if (not isinstance(data, dict) or type(data.get('version')) is not int or data['version'] != 1
                    or not isinstance(data.get('plugins'), list)):
                continue
            for plugin in data['plugins']:
                if not isinstance(plugin, dict) or plugin.get('plugin') != 'riskScore' or plugin.get('sha') != head:
                    continue
                level, reasons = plugin.get('level'), plugin.get('explanations')
                if (type(level) is int and 1 <= level <= 4 and isinstance(reasons, list)
                        and reasons and all(isinstance(reason, str) and reason.strip() for reason in reasons)):
                    return []
    return ['Missing valid riskScore metadata for the current PR head; provide level 1-4 and an explanation.']


def linear_issue(issue, key):
    query = 'query($id: String!) { issue(id: $id) { description labels { nodes { name } } } }'
    request = urllib.request.Request(
        'https://api.linear.app/graphql',
        data=json.dumps({'query': query, 'variables': {'id': issue}}).encode(),
        headers={'Content-Type': 'application/json', 'Authorization': key})
    with urllib.request.urlopen(request, timeout=15) as response:
        data = json.load(response)
    node = (data.get('data') or {}).get('issue')
    if node is None:
        raise LookupError(f'{issue} not found in Linear')
    return node


def spec_problems(issue, description):
    body = _active_prose(description or '').replace('\0', '')
    sections = {}
    active = None
    for line in body.splitlines():
        field = re.fullmatch(r'(?:#{1,6}[ \t]+)?(?:\*\*)?'
                             r'(Done means|First platform|Evidence required|Decisions)'
                             r'(?:\*\*)?:?(?:\*\*)?(?:[ \t]+(.*)|[ \t]*)', line.strip(), re.IGNORECASE)
        if field:
            active = field[1].lower()
            sections[active] = [field[2] or '']
        elif active:
            sections[active].append(line)
    required = {'done means', 'first platform', 'evidence required', 'decisions'}
    missing = required - sections.keys()
    missing |= {name for name in required - {'decisions'} if name in sections and not ''.join(sections[name]).strip()}
    return [f'{issue}: missing spec sections: {", ".join(sorted(missing))}'] if missing else []


def label_problems(issues, labels_of):
    found = []
    for issue in issues:
        blocking = [l for l in labels_of(issue) if l.lower() in BLOCKING_LABELS]
        if blocking:
            found.append(f'{issue} is labelled {", ".join(blocking)}, so merging must not close it. '
                         f'Write "Refs {issue}" instead, or remove the label once it is resolved.')
    return found


def main():
    body = os.environ.get('PR_BODY', '')
    found = problems(body)
    head = os.environ.get('PR_HEAD_SHA')
    if head:
        comments = json.loads(os.environ.get('PR_COMMENTS', '[]'))
        found += risk_problems([body, *comments], head)
    branch = os.environ.get('PR_BRANCH', '')
    issue = re.match(r'pri-(\d+)-', branch)
    if issue and not re.search(r'\b(?:refs|fix(?:es|ed)?|close[sd]?|resolve[sd]?)\s+PRI-'
                               + issue.group(1) + r'\b', _active_prose(body), re.IGNORECASE):
        found.append('The PR must reference its branch issue with Fixes or Refs PRI-' + issue.group(1))
    issues = fixed_issues(body)
    referenced = sorted(set(value.upper() for value in re.findall(r'\bPRI-\d+\b', _active_prose(body), re.IGNORECASE)))
    key = os.environ.get('LINEAR_API_KEY')
    if referenced and key:
        records = {issue.upper(): linear_issue(issue.upper(), key) for issue in referenced}
        found += label_problems(issues, lambda issue: [label['name'] for label in records[issue]['labels']['nodes']])
        for issue, record in records.items():
            found += spec_problems(issue, record.get('description'))
    elif referenced:
        found.append('LINEAR_API_KEY is required to validate referenced issue specs and closing labels.')
    for problem in found:
        print('::error::' + problem)
    if found:
        sys.exit(1)
    print('PR description OK')


if __name__ == '__main__':
    main()
