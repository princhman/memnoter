import { editorExtensions } from "./support/editor.mjs";
import assert from 'node:assert/strict';
import { test } from 'node:test';
import { Editor } from '@tiptap/core';
import { closeHistory } from '@tiptap/pm/history';
import { execEditor, editorState } from '../src/editor-host/commands.ts';

function createEditor() {
  const editor = new Editor({ element: null, extensions: editorExtensions({ collaborative: false }),
    content: { type: 'doc', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Selected text' }] }] } });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  editor.commands.setTextSelection({ from: 1, to: 9 });
  return editor;
}

test('native toolbar formats the selected text and reports the resulting document and selection', () => {
  const editor = createEditor();
  try {
    for (const mark of ['bold', 'italic', 'underline', 'strike', 'code']) {
      assert.equal(execEditor(editor, mark), true);
      assert.ok(editorState(editor).marks.includes(mark));
      assert.equal(execEditor(editor, mark), true);
      assert.ok(!editorState(editor).marks.includes(mark));
    }
    execEditor(editor, 'setHighlight', { color: 'purple' });
    assert.equal(editorState(editor).highlightColor, 'purple');
    assert.ok(editorState(editor).marks.includes('highlight'));
    execEditor(editor, 'removeHighlight');
    assert.equal(editorState(editor).highlightColor, null);
    assert.ok(!editorState(editor).marks.includes('highlight'));
    for (const level of [1, 2, 3]) {
      assert.equal(execEditor(editor, 'heading', { level }), true);
      assert.equal(editorState(editor).headingLevel, 1, "the first heading is normalized to the document root level");
    }
    execEditor(editor, 'paragraph');
    assert.equal(editorState(editor).blockType, 'paragraph');
    for (const command of ['bulletList', 'orderedList', 'blockquote']) {
      execEditor(editor, command);
      assert.equal(editorState(editor)[command], true);
      execEditor(editor, command);
      assert.equal(editorState(editor)[command], false);
    }
    assert.equal(editorState(editor).hasSelection, true);
    execEditor(editor, 'link', { href: 'https://example.com' });
    assert.equal(editor.getAttributes('link').href, 'https://example.com');
    execEditor(editor, 'link', { href: null });
    assert.equal(editor.isActive('link'), false);
    execEditor(editor, 'makeCard');
    assert.equal(editor.state.doc.textContent, '{{Selected}} text');
  } finally { editor.destroy(); }
});

test('invalid native commands cannot invoke arbitrary editor methods or mutate content', () => {
  const editor = createEditor();
  try {
    const before = editor.getJSON();
    for (const [command, args] of [['destroy', {}], ['heading', { level: 7 }], ['link', {}], ['insertImage', {}], ['fold', { id: 'missing' }]]) {
      assert.throws(() => execEditor(editor, command, args));
      assert.deepEqual(editor.getJSON(), before);
    }
  } finally { editor.destroy(); }
});


test('native focus follows the innermost section through body text and section boundaries', () => {
  const paragraph = text => ({ type: 'paragraph', content: [{ type: 'text', text }] });
  const heading = (level, text) => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text }] });
  const editor = new Editor({ element: null, extensions: editorExtensions({ collaborative: false }),
    content: { type: 'doc', content: [paragraph('Preface'), heading(1, 'Root'), heading(2, 'Child'), paragraph('Body'),
      heading(3, 'Nested'), { type: 'bulletList', content: [{ type: 'listItem', content: [paragraph('List body')] }] },
      heading(2, 'Sibling'), paragraph('Last body')] } });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  try {
    const cases = [ ['Preface', null], ['Root', ['Root', 1]], ['Body', ['Child', 2]],
      ['List body', ['Nested', 3]], ['Sibling', ['Sibling', 2]], ['Last body', ['Sibling', 2]] ];
    for (const [text, expected] of cases) {
      let pos;
      editor.state.doc.descendants((node, offset) => { if (node.isText && node.text === text) pos = offset; });
      editor.commands.setTextSelection(pos + 1);
      const selection = editor.state.selection.from;
      const section = editorState(editor).focusableSection;
      assert.deepEqual(section && [section.title, section.level], expected, text);
      assert.equal(execEditor(editor, 'focusCurrentSection'), expected !== null);
      const focused = editorState(editor);
      assert.equal(focused.focusedSectionId, section?.id ?? null);
      if (expected) {
        assert.equal(typeof focused.focusedSectionId, 'string');
        assert.ok(focused.focusedSectionPath.every(crumb => typeof crumb.id === 'string'));
      }
      assert.equal(editor.state.selection.from, selection, 'focusing from body retains the caret');
      editor.commands.showDocument();
    }
    // Shared hierarchy correction changes the heading levels consumed by state.
    editor.commands.setTextSelection(1);
    editor.commands.setHeading({ level: 6 });
    assert.equal(editorState(editor).focusableSection.level, 1);
  } finally { editor.destroy(); }
});

test('native outline hides folded descendants and headings outside focus, and navigation retains focus', async () => {
  const { editorOutline, editorOutlines } = await import('../src/editor-host/commands.ts');
  const h = (level, text) => ({ type: 'heading', attrs: { level, 'data-toc-id': text }, content: [{ type: 'text', text }] });
  const editor = new Editor({ element: null, extensions: editorExtensions({ collaborative: false }),
    content: { type: 'doc', content: [h(1, 'Parent'), h(2, 'Child'), h(3, 'Grandchild'), h(1, 'Other')] } });
  editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
  try {
    execEditor(editor, 'fold', { id: 'Child' });
    assert.deepEqual(editorOutline(editor).map(h => [h.id, h.folded]), [['Parent', false], ['Child', true], ['Other', false]]);
    execEditor(editor, 'focusSection', { id: 'Parent' });
    assert.deepEqual(editorOutline(editor).map(h => h.id), ['Parent', 'Child']);
    const focused = editorState(editor).focusedSectionId;
    execEditor(editor, 'scrollToHeading', { id: 'Child' });
    assert.equal(editorState(editor).focusedSectionId, focused);
    execEditor(editor, 'unfold', { id: 'Child' });
    assert.deepEqual(editorOutline(editor).map(h => h.id), ['Parent', 'Child', 'Grandchild']);
    execEditor(editor, 'fold', { id: 'Child' });
    execEditor(editor, 'focusSection', { id: 'Other' });
    assert.deepEqual(editorOutline(editor).map(h => h.id), ['Other']);
    assert.deepEqual(editorOutlines(editor).allHeadings.map(h => h.id), ['Parent', 'Child', 'Grandchild', 'Other'], 'Contents retains the whole hierarchy');
    execEditor(editor, 'scrollToHeading', { id: 'Grandchild', revealHidden: true });
    assert.equal(editorState(editor).focusedSectionId, null, 'navigating outside focus reveals the note');
    assert.deepEqual(editorOutline(editor).map(h => h.id), ['Parent', 'Child', 'Grandchild', 'Other'], 'navigating to a folded descendant reveals its ancestors');
    execEditor(editor, 'fold', { id: 'Parent' });
    execEditor(editor, 'focusSection', { id: 'Grandchild', revealHidden: true });
    assert.equal(editorState(editor).focusedSectionId, 'Grandchild');
    assert.deepEqual(editorOutline(editor).map(h => h.id), ['Grandchild']);
    execEditor(editor, 'fold', { id: 'Parent' });
    execEditor(editor, 'focusSection', { id: 'Parent', revealHidden: true });
    assert.deepEqual(editorOutline(editor).map(h => h.id), ['Parent', 'Child', 'Grandchild'], 'focusing a folded section opens its own content');
  } finally { editor.destroy(); }
});

// Exercise the installed keymaps in their real priority order, without a DOM.
function pressBackspace(editor) {
  return editor.state.plugins.some(plugin => plugin.props.handleKeyDown?.(
    editor.view, { key: 'Backspace', keyCode: 8, preventDefault() {} },
  ));
}

test('Backspace at a heading start removes its format in place before joining rows', async t => {
  const { headingNumberingKey } = await import('../src/lib/heading-numbering.ts');
  const { getFoldedIds } = await import('../src/lib/heading-fold.ts');
  const p = text => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });
  const h = (text, level = 1) => ({ ...p(text), type: 'heading', attrs: { level, 'data-toc-id': text || null } });
  const makeEditor = (content, numbered) => {
    const editor = new Editor({ element: null,
      extensions: editorExtensions({ collaborative: false }),
      content: { type: 'doc', content } });
    editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
    editor.view.dispatch(editor.state.tr.setMeta(headingNumberingKey, numbered));
    return editor;
  };
  for (const numbered of [false, true]) {
    for (const text of ['', 'Title']) {
      for (const above of [null, p(''), p('Previous'), h('Previous')]) {
        await t.test(`numbered=${numbered}, text=${JSON.stringify(text)}, above=${above?.type ?? 'none'}:${above?.content[0]?.text ?? ''}`, () => {
          const editor = makeEditor([...(above ? [above] : []), h(text), p('Body'), h('Next')], numbered);
          try {
            const position = above ? editor.state.doc.firstChild.nodeSize : 0;
            editor.commands.setTextSelection(position + 1);
            if (text) editor.commands.toggleFold(position);
            const before = editor.state.doc;
            assert.equal(pressBackspace(editor), true);
            assert.equal(editor.state.doc.childCount, before.childCount, 'keep the row');
            assert.equal(editor.state.doc.nodeAt(position).type.name, 'paragraph');
            assert.equal(editor.state.doc.nodeAt(position).textContent, text);
            assert.equal(editor.state.selection.from, position + 1);
            assert.equal(editor.state.selection.empty, true);
            assert.equal(editor.state.doc.child(above ? 2 : 1).textContent, 'Body');
            assert.deepEqual(getFoldedIds(editor.state), [], 'converted heading no longer hides its body');
            assert.equal(editor.commands.undo(), true);
            assert.ok(editor.state.doc.eq(before), 'one undo restores the heading and content');
            assert.deepEqual(getFoldedIds(editor.state), text ? [text] : [], 'undo restores the fold');
            assert.equal(pressBackspace(editor), true);
            if (above) {
              assert.equal(pressBackspace(editor), true);
              assert.equal(editor.state.doc.childCount, before.childCount - 1, 'second press joins normally');
            }
          } finally { editor.destroy(); }
        });
      }
    }
  }
  for (const container of ['blockquote', 'bulletList']) {
    await t.test(`heading inside ${container}`, () => {
      const content = container === 'blockquote'
        ? [{ type: container, content: [h('Title')] }]
        : [{ type: container, content: [{ type: 'listItem', content: [p('Item'), h('Title')] }] }];
      const editor = makeEditor(content, true);
      try {
        let position;
        editor.state.doc.descendants((node, pos) => { if (node.type.name === 'heading') position = pos; });
        editor.commands.setTextSelection(position + 1);
        const before = editor.state.doc;
        assert.equal(pressBackspace(editor), true);
        assert.equal(editor.state.doc.nodeAt(position).type.name, 'paragraph');
        assert.equal(editor.state.doc.nodeAt(position).textContent, 'Title');
        assert.equal(editor.state.selection.from, position + 1);
        assert.equal(editor.state.doc.firstChild.type.name, container);
        assert.equal(editor.commands.undo(), true);
        assert.ok(editor.state.doc.eq(before));
      } finally { editor.destroy(); }
    });
  }
  await t.test('hierarchy correction, middle caret and range selections', () => {
    const editor = makeEditor([h('Root'), h('Child', 2), h('Nested', 3)], true);
    try {
      editor.commands.setTextSelection(1);
      const before = editor.state.doc;
      assert.equal(pressBackspace(editor), true);
      assert.deepEqual(editor.getJSON().content.map(node => [node.type, node.attrs?.level]),
        [['paragraph', undefined], ['heading', 1], ['heading', 2], ['paragraph', undefined]]);
      assert.equal(editor.commands.undo(), true);
      assert.ok(editor.state.doc.eq(before), 'hierarchy correction shares the undo step');
      editor.commands.setTextSelection(3);
      assert.equal(pressBackspace(editor), false, 'middle caret falls through to native text deletion');
      assert.ok(editor.state.doc.eq(before));
      editor.commands.setTextSelection({ from: 1, to: 3 });
      assert.equal(pressBackspace(editor), true);
      assert.equal(editor.state.doc.firstChild.type.name, 'heading');
      assert.equal(editor.state.doc.firstChild.textContent, 'ot');
    } finally { editor.destroy(); }
  });
});

test('PRI-342: outline edits clamp at h6, split prose, promote deleted lines and undo atomically', () => {
  const p = text => ({ type: 'paragraph', content: text ? [{ type: 'text', text }] : [] });
  const h = (level, text) => ({ ...p(text), type: 'heading', attrs: { level } });
  const editor = createEditor();
  const levels = () => editor.getJSON().content.filter(n => n.type === 'heading').map(n => n.attrs.level);
  try {
    editor.commands.setContent({ type: 'doc', content: [p(''), ...[1, 2, 3, 4, 5, 6].map(n => h(n, `h${n}`)), h(1, 'Later')] });
    editor.commands.setTextSelection(1);
    editor.view.dispatch(closeHistory(editor.state.tr));
    const before = editor.state.doc;
    assert.equal(editor.commands.insertHeadingAbove(), true);
    assert.deepEqual(levels(), [1, 2, 3, 4, 5, 6, 6, 1]);
    assert.equal(editor.commands.undo(), true);
    assert.ok(editor.state.doc.eq(before));
    assert.equal(editor.commands.redo(), true);
    assert.deepEqual(levels(), [1, 2, 3, 4, 5, 6, 6, 1]);

    editor.commands.setContent({ type: 'doc', content: [p('beforeafter'), h(1, 'Child'), h(2, 'Nested'), h(1, 'Later')] });
    editor.commands.setTextSelection(7);
    editor.commands.insertHeadingAbove();
    assert.deepEqual(editor.getJSON().content.slice(0, 3).map(n => [n.type, n.content?.[0]?.text ?? '']),
      [['paragraph', 'before'], ['heading', ''], ['paragraph', 'after']]);
    assert.deepEqual(levels(), [1, 2, 3, 1]);

    for (const operation of ['line', 'empty', 'paragraph']) {
      editor.commands.setContent({ type: 'doc', content: [h(1, operation === 'empty' ? '' : 'Root'), h(2, 'A'), h(3, 'B'), h(2, 'C'), h(3, 'D'), h(1, 'Later')] });
      editor.commands.setTextSelection(1);
      editor.view.dispatch(closeHistory(editor.state.tr));
      const original = editor.state.doc;
      if (operation === 'line') editor.commands.deleteRange({ from: 0, to: editor.state.doc.firstChild.nodeSize });
      else if (operation === 'empty') pressBackspace(editor);
      else editor.chain().deleteRange({ from: 1, to: 5 }).setParagraph().run();
      assert.deepEqual(levels(), [1, 2, 1, 2, 1], operation);
      assert.equal(editor.commands.undo(), true);
      assert.ok(editor.state.doc.eq(original), operation);
    }
  } finally { editor.destroy(); }
});

for (const command of ['joinForward', 'joinBackward']) {
  test(`PRI-342: ${command} promotes the removed heading section`, () => {
    const h = (level, text) => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text }] });
    const editor = createEditor();
    try {
      editor.commands.setContent({ type: 'doc', content: [h(1, 'Root'), h(2, 'A'), h(2, 'B'), h(3, 'Child'), h(2, 'Later')] });
      // Delete at A's end and Backspace at B's start share the same join.
      editor.commands.setTextSelection(command === 'joinForward' ? 8 : 10);
      editor.view.dispatch(closeHistory(editor.state.tr));
      const before = editor.state.doc;
      assert.equal(editor.commands[command](), true, command);
      assert.deepEqual(editor.getJSON().content.filter(n => n.type === 'heading').map(n => [n.attrs.level, n.content[0].text]),
        [[1, 'Root'], [2, 'AB'], [2, 'Child'], [2, 'Later']], command);
      assert.equal(editor.commands.undo(), true);
      assert.ok(editor.state.doc.eq(before), command);
    } finally { editor.destroy(); }
  });
}

test('PRI-500: parent section uses the caret, preserves levels, and undoes once', () => {
  const p = text => ({ type: 'paragraph', ...(text ? { content: [{ type: 'text', text }] } : {}) });
  const h = level => ({ type: 'heading', attrs: { level }, content: [{ type: 'text', text: `Title ${level}` }] });
  const prefix = [h(1), h(2), h(3)];
  const cases = [
    [prefix, p('beforeafter'), 0, '', 'beforeafter'],
    [prefix, p('beforeafter'), 6, 'before', 'after'],
    [prefix, p('beforeafter'), 11, 'beforeafter', ''],
    [prefix, p(''), 0, '', ''],
    [[h(1)], p('body'), 2, 'bo', 'dy'],
    [[], p('body'), 2, 'bo', 'dy'],
    [prefix.slice(0, 2), h(3), 3, 'Title 3', ''],
    [prefix, { type: 'blockquote', content: [p('body')] }, 2, 'body', ''],
    [prefix, { type: 'bulletList', content: [{ type: 'listItem', content: [p('body')] }] }, 3, 'body', ''],
    [prefix, { type: 'mathBlock', content: [{ type: 'text', text: 'x+y' }] }, 1, 'x+y', ''],
    [prefix, { type: 'codeBlock', content: [{ type: 'text', text: 'body' }] }, 1, 'body', ''],
    [prefix, { type: 'details', content: [{ type: 'detailsSummary', content: [{ type: 'text', text: 'Summary' }] }, { type: 'detailsContent', content: [p('body')] }] }, 2, 'Summarybody', ''],
  ];
  for (const [headings, block, offset, left, right] of cases) {
    const editor = new Editor({ element: null, extensions: editorExtensions({ collaborative: false }), content: { type: 'doc', content: [...headings, block, p('following')] } });
    editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
    try {
      const start = headings.reduce((sum, node) => sum + editor.schema.nodeFromJSON(node).nodeSize, 0);
      editor.commands.setTextSelection(start + 1 + offset);
      const before = editor.getJSON();
      editor.view.dispatch(closeHistory(editor.state.tr));
      assert.equal(editor.commands.insertSection('parent'), true);
      const nodes = [];
      editor.state.doc.forEach(node => nodes.push(node));
      const inserted = nodes.findIndex((node, i) => i >= headings.length && node.type.name === 'heading' && !node.content.size);
      assert.ok(inserted >= 0, JSON.stringify(block));
      assert.equal(nodes[inserted].attrs.level, headings.length >= 2 ? 2 : 1);
      assert.deepEqual(nodes.slice(0, headings.length).map(n => n.attrs.level), headings.map(n => n.attrs.level));
      assert.equal(editor.state.selection.$from.parent, nodes[inserted]);
      if (left) assert.equal(nodes[inserted - 1].textContent, left);
      if (right) assert.equal(nodes[inserted + 1].textContent, right);
      assert.equal(editor.commands.undo(), true);
      assert.deepEqual(editor.getJSON(), before);
    } finally { editor.destroy(); }
  }
});

test('PRI-500: parent section promotes every following branch once and preserves ids on undo', () => {
  for (const [currentLevel, descendants] of [[2, [[3, 'C'], [3, 'D']]], [2, [[3, 'C'], [4, 'Deep'], [3, 'D']]], [2, []], [1, [[2, 'C'], [3, 'Deep'], [2, 'D']]]]) {
    const prefix = currentLevel === 1 ? [] : [[1, 'A']];
    const headings = [...prefix, [currentLevel, 'B'], ...descendants, [currentLevel, 'Boundary'], [currentLevel + 1, 'Untouched']];
    const editor = new Editor({ element: null, extensions: editorExtensions({ collaborative: false }), content: {
      type: 'doc', content: headings.map(([level, text]) => ({ type: 'heading', attrs: { level, id: text, 'data-toc-id': text }, content: [{ type: 'text', text }] })),
    } });
    editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
    try {
      editor.commands.setTextSelection(prefix.length * 3 + 2);
      editor.view.dispatch(closeHistory(editor.state.tr));
      const before = editor.getJSON();
      assert.equal(editor.commands.insertSection('parent'), true);
      const after = editor.getJSON().content.filter(node => node.type === 'heading');
      assert.deepEqual(after.map(node => [node.attrs.level, node.content?.[0]?.text ?? '']),
        [...prefix, [currentLevel, 'B'], [1, ''], ...descendants.map(([level, text]) => [level - (currentLevel > 1 ? 1 : 0), text]), [currentLevel, 'Boundary'], [currentLevel + 1, 'Untouched']]);
      assert.deepEqual(after.filter(node => node.content).map(node => [node.attrs.id, node.attrs['data-toc-id']]), headings.map(([, text]) => [text, text]));
      assert.equal(editor.commands.undo(), true);
      assert.deepEqual(editor.getJSON(), before);
    } finally { editor.destroy(); }
  }
});

test('PRI-500: a parent inserted outside section focus reveals its caret and keeps a distinct sidebar id', () => {
  for (const sidebarSections of [false, true]) {
    const extensions = editorExtensions({ collaborative: false }).map(extension => extension.name === 'sections' ? extension.configure({ sidebarSectionsEnabled: () => sidebarSections }) : extension);
    const editor = new Editor({ element: null, extensions, content: { type: 'doc', content: [[1, 'Root'], [2, 'Topic'], [3, 'Detail'], [null, 'Body'], [null, 'Following']].map(([level, text]) => ({ type: level ? 'heading' : 'paragraph', attrs: level ? { level, 'data-toc-id': text } : {}, content: [{ type: 'text', text }] })) } });
    editor.view.updateState(editor.state.reconfigure({ plugins: editor.extensionManager.plugins }));
    try {
      let headingPos, bodyPos;
      editor.state.doc.forEach((node, pos) => { if (node.textContent === 'Detail') headingPos = pos; if (node.textContent === 'Body') bodyPos = pos; });
      editor.commands.showSection(headingPos);
      editor.commands.setTextSelection(bodyPos + 3);
      assert.equal(editor.commands.insertSection('parent'), true);
      const inserted = editor.state.selection.$from.parent;
      assert.equal(inserted.type.name, 'heading');
      assert.equal(inserted.attrs.level, 2);
      if (sidebarSections) {
        assert.ok(inserted.attrs['data-toc-id']);
        assert.notEqual(inserted.attrs['data-toc-id'], editor.state.doc.nodeAt(headingPos).attrs['data-toc-id']);
      }
      assert.equal(editorState(editor).focusableSection.level, 2);
      assert.equal(editorState(editor).focusedSectionId, sidebarSections ? null : inserted.attrs['data-toc-id']);
    } finally { editor.destroy(); }
  }
});
