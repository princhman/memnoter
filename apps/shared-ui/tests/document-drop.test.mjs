import assert from "node:assert/strict";
import test from "node:test";
import { droppedDocumentGroups, requiresModule } from "../src/lib/document-drop.ts";
import { blankProject, importProject, packProject } from "../src/lib/latex/archive.ts";

test("loose PDFs and Markdown files can go straight to Unassigned", () => {
  const pdf = new File([], "Slides.PDF");
  const presentation = new File([], "Slides.pptx");
  const markdown = new File([], "Notes.MARKDOWN");
  assert.equal(requiresModule([pdf, markdown]), false);
  assert.equal(requiresModule([presentation]), true);
  assert.equal(requiresModule([pdf, markdown, presentation]), true);
  assert.equal(requiresModule([]), false);
});

test("each dropped ZIP is its own project and other files stay separate", async () => {
  const projects = await Promise.all(["one", "two"].map(async name => {
    const project = blankProject();
    project.write("main.tex", name);
    return new File([await packProject(project)], name + ".zip");
  }));
  const pdf = new File([], "reading.pdf");
  const groups = droppedDocumentGroups([...projects, pdf]);
  assert.deepEqual(groups.map(group => group.project), [true, true, false]);
  assert.deepEqual(await Promise.all(groups.slice(0, 2).map(async group =>
    (await importProject(group.files)).read("main.tex"))), ["one", "two"]);
  assert.equal(groups[2].files[0], pdf);
  const sources = [new File([], "main.tex"), new File([], "figure.png")];
  const markdown = new File([], "reading.md");
  assert.deepEqual(droppedDocumentGroups([...sources, markdown]), [{ project: true, files: sources }, { project: false, files: [markdown] }]);
});
