import assert from 'node:assert/strict';
import { test } from 'node:test';
import { spawn, execFileSync } from 'node:child_process';
import { createInterface } from 'node:readline';
import { readFile } from 'node:fs/promises';
import { fileURLToPath } from 'node:url';
import { browserHarness } from './support/browser.mjs';
import { pdfBytes } from './browser/pdf-region-selection-pdf.mjs';
const workspace=fileURLToPath(new URL('../../..',import.meta.url));

test('PDF crops create nested revisioned questions through the gated real core and reopen offline',async()=>{
  execFileSync('cargo',['build','-p','memnoter-core','--example','command-harness'],{cwd:workspace,env:{...process.env,CARGO_BUILD_JOBS:'4'},stdio:'pipe'});
  const child=spawn(`${workspace}/target/debug/examples/command-harness`,['--question-bank-dev'],{stdio:['pipe','pipe','inherit']});
  const pending=[]; createInterface({input:child.stdout}).on('line',line=>pending.shift()(JSON.parse(line)));
  const call=async(command,args={})=>{ const result=await new Promise(resolve=>{pending.push(resolve);child.stdin.write(JSON.stringify({command,args})+'\n');});if(result.error)throw new Error(result.error.message??result.error);return result.value; };
  const {createServer,webkit}=browserHarness(import.meta.url);let server,browser;
  try {
    const module=await call('create_module',{name:'Mechanics'});
    // Intrinsic 90-degree rotation: selection coordinates must remain in the
    // displayed page frame, rather than being rotated a second time.
    const source=pdfBytes(2,90).toString();
    const pdf=await call('add_document_bytes',{moduleId:module,name:'Motion.pdf',bytes:[...Buffer.from(source)]});
    server=await createServer({server:{port:0,strictPort:false},logLevel:'error'});await server.listen();
    browser=await webkit.launch(); const page=await browser.newPage({viewport:{width:1220,height:900},deviceScaleFactor:2});
    await page.exposeFunction('bankCall',async(command,args={})=>{
      if(command==='plugin:event|listen'||command==='plugin:event|unlisten')return 1;
      if(command==='resolve_card_image') {const path=await call(command,args);return 'data:image/png;base64,'+(await readFile(path)).toString('base64');}
      if(command==='document_path')return '/bank-source.pdf';
      return call(command,args);
    });
    await page.addInitScript(()=>{Object.defineProperty(navigator,'platform',{get:()=> 'MacIntel'});window.installTestBridge({tauri:{invoke:(command,args)=>window.bankCall(command,args)}});});
    await page.route('**/bank-source.pdf',route=>route.fulfill({contentType:'application/pdf',body:Buffer.from(source)}));
    const url=`http://localhost:${server.httpServer.address().port}/tests/browser/question-bank.html?module=${module}&pdf=${pdf.id}`;
    await page.goto(url);
    await page.getByRole('region',{name:'Question bank',exact:true}).waitFor();
    const crop=async({waitForDialog=true}={})=>{
      // Saving re-arms the tool. Read its pressed state only after the pending
      // dialog releases it, so a queued click cannot switch it back off.
      const tool = page.getByRole('button',{name:'Crop question',exact:true}).and(page.locator(':enabled'));
      await tool.waitFor();
      if (await tool.getAttribute('aria-pressed') !== 'true') await tool.click();
      const area=page.getByLabel('Drag a region on this PDF page').first();await area.waitFor();
      const box=await area.boundingBox();await page.mouse.move(box.x+box.width*.25,box.y+box.height*.25);await page.mouse.down();await page.mouse.move(box.x+box.width*.75,box.y+box.height*.75);await page.mouse.up();
      if(waitForDialog)await page.getByRole('dialog',{name:'Add crop to question bank'}).waitFor();
    };
    // Send Q at the first enabled dialog commit, without Playwright's polling
    // giving a late keyboard subscription time to catch up.
    await page.evaluate(() => {
      const observer = new MutationObserver(() => {
        const dialog = document.querySelector('[role="dialog"][aria-label="Add crop to question bank"]');
        const button = dialog && [...dialog.querySelectorAll('button')].find(b => b.textContent.startsWith('Question 1'));
        if (!button || button.disabled) return;
        observer.disconnect();
        document.body.dispatchEvent(new KeyboardEvent('keydown', { key: 'q', bubbles: true, cancelable: true }));
      });
      observer.observe(document.body, { childList: true, subtree: true, attributes: true });
    });
    await crop({waitForDialog:false});
    await page.getByRole('article',{name:'Question 1',exact:true}).getByRole('img').waitFor();
    let bank=await call('question_bank_get',{moduleId:module});const qid=Object.keys(bank.questions)[0]; const first=bank.questions[qid].revisionId;
    const rev=bank.revisions[first]; const firstCrop=Object.values(rev.crops)[0];
    assert.equal(firstCrop.rotation,90);assert.equal(firstCrop.pageIndex,0);
    for(const [i,actual] of firstCrop.rect.entries())assert.ok(Math.abs(actual-[.25,.25,.5,.5][i])<.002);
    await crop();await page.getByRole('button',{name:/^Add to 1\b/}).click();
    await page.waitForFunction(()=>document.querySelectorAll('article img').length===2);
    await crop();await page.getByRole('button',{name:/^Part 1\(a\)/}).click();
    await page.locator('[aria-label="Add next crops to 1(a)"][aria-pressed=true]').waitFor();
    await crop();await page.getByRole('button',{name:/^Sub-part 1\(a\)\(i\)/}).click();
    await page.locator('[aria-label="Add next crops to 1(a)(i)"][aria-pressed=true]').waitFor();
    await page.waitForFunction(()=>document.querySelectorAll('article img').length===4);
    const part = page.locator('article .bank-disclosure button').nth(1);
    const bounds = await part.boundingBox();
    assert.ok(bounds.width >= 28 && bounds.height >= 28);
    await part.click({ position: { x: 2, y: 2 } });
    await page.mouse.click(4, 4);
    assert.equal(await part.evaluate(button => button.closest('.bank-drag-row').matches(':hover,:focus-within')), false);
    assert.equal(await part.getAttribute('aria-expanded'), 'false');
    assert.equal(await part.evaluate(button => getComputedStyle(button.parentElement).opacity), '1');
    await part.click();
    await page.waitForFunction(()=>document.querySelectorAll('article img').length===4);
    const firstImage = page.locator('article img').first();
    const cropMenu = page.getByRole('button', { name: 'Crop actions', exact: true }).first();
    await firstImage.hover();
    assert.equal(await cropMenu.evaluate(button => getComputedStyle(button.parentElement).opacity), '0');
    await firstImage.click();
    const imageBox = await firstImage.boundingBox(), menuBox = await cropMenu.boundingBox();
    assert.ok(Math.abs(imageBox.x + imageBox.width - menuBox.x - menuBox.width - 8) < 1);
    assert.ok(Math.abs(menuBox.y - imageBox.y - 8) < 1);
    await cropMenu.click();
    await page.getByRole('menuitem',{name:'Move down',exact:true}).click();
    await page.getByRole('menu').waitFor({state:'detached'});
    await page.locator('article img').last().click();
    await page.getByRole('button',{name:'Crop actions',exact:true}).last().click();
    await page.getByRole('menuitem',{name:'Remove crop',exact:true}).click();
    await page.waitForFunction(()=>document.querySelectorAll('article img').length===3);
    bank=await call('question_bank_get',{moduleId:module});assert.deepEqual(bank.revisions[first],rev,'published revision stays immutable');
    assert.equal(Object.keys(bank.answers).length,0,'no answer/ink stage is authored');
    await page.reload();
    await page.waitForFunction(()=>document.querySelectorAll('article img').length===3&&[...document.querySelectorAll('article img')].every(img=>img.complete&&img.naturalWidth>0));
    assert.equal(await page.locator('article [aria-pressed=true]').count(),1,'reload keeps the remembered crop target');
    await page.evaluate(()=>{for(const key of Object.keys(localStorage))if(key.startsWith('bank-target:'))localStorage.removeItem(key);});
    await page.reload();
    await page.locator('article [aria-pressed=true]').first().waitFor();
    assert.equal(await page.locator('article [aria-pressed=true]').count(),1,'with nothing remembered the last part is the default target');
    await crop();
    await page.getByRole('button',{name:/^Part /}).waitFor();await page.getByRole('button',{name:/^Add to /}).waitFor();
    await page.getByRole('button', {name: /^Discard/}).click();
    const label=page.locator('article[aria-label="Question 1"] button[title="Right-click to rename"]').first();
    await label.click({button:'right'});
    await page.getByRole('menuitem',{name:'Rename question',exact:true}).click();await page.getByRole('textbox',{name:'Name'}).fill('Quantum mechanics');await page.keyboard.press('Enter');
    await page.getByRole('article', { name: 'Question Quantum mechanics', exact: true }).getByRole('button',{name:/^Add next crops to Quantum mechanics/}).first().waitFor();
    bank=await call('question_bank_get',{moduleId:module});assert.equal(bank.questions[qid].title,'Quantum mechanics');
    await page.reload();await page.locator('article img').first().waitFor();
    await crop();
    await page.getByRole('button',{name:/^Question 1\b/}).waitFor();
    await page.keyboard.press('q');
    await page.getByRole('article',{name:'Question 1',exact:true}).getByRole('img').waitFor();
    await crop();
    const dialog = page.getByRole('dialog', { name: 'Add crop to question bank' });
    await dialog.getByRole('button', { name: /^Target .*change$/ }).click();
    const destinations = page.getByRole('menu', { name: 'Choose where crops go' });
    await destinations.waitFor();
    await page.keyboard.press('End');
    await page.keyboard.press('q');
    await destinations.getByRole('menuitem', { name: 'Quantum mechanics Motion', exact: true })
      .and(page.locator(':focus')).waitFor({ timeout: 5000 });
    await page.keyboard.press('Escape');
    await destinations.waitFor({ state: 'hidden' });
    assert.equal(await dialog.isVisible(), true, 'Escape closes only the destination menu');
    await dialog.getByRole('button', { name: /^Discard/ }).click();
    bank = await call('question_bank_get', { moduleId: module });
    assert.equal(Object.keys(bank.questions).length, 2, 'typing in the menu does not save a crop');
    await page.reload();
    await page.waitForFunction(()=>document.querySelectorAll('article img').length===4&&[...document.querySelectorAll('article img')].every(img=>img.complete&&img.naturalWidth>0));
    await page.context().setOffline(true);
    assert.equal(await page.locator('article img').evaluateAll(images=>images.every(img=>img.naturalWidth>0)),true);
    assert.ok(await call('question_bank_enabled'));await assert.rejects(call('sync_enable',{account:'no-sync'}),/cannot sync/);
    await page.context().setOffline(false);

    const forces = await call('add_document_bytes', { moduleId: module, name: 'Forces.pdf', bytes: [...Buffer.from(source)] });
    await page.goto(new URL(`?module=${module}&pdf=${forces.id}`, url).href);
    await crop();
    const chooseTarget = dialog.getByRole('button', { name: 'Choose a question to add to' });
    assert.equal(await chooseTarget.innerText(), 'Add to…');
    await dialog.getByRole('button', { name: /^Question 1\b/ }).waitFor();
    assert.equal(await dialog.getByRole('button', { name: /^(Add to |Part |Sub-part )/ }).count(), 0);
    await chooseTarget.click();
    await destinations.waitFor();
    assert.equal(await destinations.locator('[aria-current="true"]').count(), 0, "another PDF has no suggested destination");
    await destinations.getByRole('menuitem', { name: 'Quantum mechanics Motion', exact: true }).click();
    await dialog.getByRole('button', { name: /^Add to Quantum mechanics\b/ }).waitFor();
    await dialog.getByRole('button', { name: /^Discard/ }).click();

    const cropPath = await call('resolve_card_image', { fileId: firstCrop.assetId });
    const { pageIndex, rect, rotation, pixelSize } = firstCrop;
    const { questionId: forcesQuestion, bank: withForces } = await call('question_bank_edit', {
      moduleId: module,
      edit: { kind: 'newQuestion', crop: { sourcePdfFileId: forces.id, pageIndex, rect, rotation, pixelSize, bytes: [...await readFile(cropPath)] } },
    });
    await call('question_bank_edit', {
      moduleId: module,
      edit: { kind: 'moveQuestion', questionId: forcesQuestion, expectedRevisionId: withForces.questions[forcesQuestion].revisionId, index: 1 },
    });
    await page.evaluate(moduleId => {
      localStorage.setItem('app-state', JSON.stringify({ modulePageByModule: { [moduleId]: 'questions' } }));
    }, module);
    await page.goto(new URL(`/${module}`, url).href);

    const questionBank = page.getByRole('region', { name: 'Question bank', exact: true });
    await questionBank.getByRole('heading', { name: 'Motion', exact: true }).waitFor();
    const bankRows = questionBank.getByRole('article');
    await bankRows.nth(2).waitFor();
    const [firstMotion, secondMotion] = await bankRows.evaluateAll(rows => rows.slice(0, 2).map(row => row.dataset.questionId));
    const forcesRow = questionBank.locator(`article[data-question-id="${forcesQuestion}"]`);
    await forcesRow.getByRole('img').waitFor();
    const fold = questionBank.getByRole('button', { name: 'Fold Motion', exact: true });
    const expand = questionBank.getByRole('button', { name: 'Expand Motion', exact: true });
    await fold.click({ timeout: 5000 });
    await page.reload();
    await expand.waitFor();
    await forcesRow.getByRole('img').waitFor();
    assert.equal(await bankRows.count(), 1);
    await expand.click();
    await bankRows.nth(2).waitFor();
    await fold.click();

    await questionBank.getByRole('button', { name: 'Create worksheet from Motion', exact: true }).click();
    const worksheet = page.getByRole('region', { name: 'Motion', exact: true });
    await worksheet.getByRole('img').first().waitFor();
    await worksheet.locator('.worksheet-answer-input').first().waitFor();
    await page.evaluate(async () => {
      document.documentElement.classList.add('dark');
      const { setAutoCorrectPastedImages } = await import('/src/lib/store.ts');
      setAutoCorrectPastedImages(true);
    });
    await worksheet.locator('img[src^="blob:"]').first().waitFor();
    assert.notEqual(await worksheet.locator('.question-sheet-body').first().evaluate(body => getComputedStyle(body).boxShadow), 'none');
    await page.evaluate(async () => {
      const { setAutoCorrectPastedImages } = await import('/src/lib/store.ts');
      setAutoCorrectPastedImages(false);
    });
    await worksheet.locator('img[src^="data:"]').first().waitFor();
    const saved = await call('question_bank_get', { moduleId: module });
    const [attempt] = Object.values(saved.attempts);
    assert.equal(attempt.title, 'Motion');
    assert.deepEqual(attempt.questions.map(pin => pin.questionId), [firstMotion, secondMotion]);

    await page.getByRole('navigation', { name: 'breadcrumb' })
      .getByRole('button', { name: 'Questions', exact: true }).click();
    await expand.click();
    await page.getByRole('button', { name: 'New worksheet', exact: true }).click();
    const choices = questionBank.getByRole('checkbox');
    await choices.nth(2).waitFor();
    assert.deepEqual(await choices.evaluateAll(inputs => inputs.map(input => input.closest('article').dataset.questionId)),
      [firstMotion, secondMotion, forcesQuestion]);
    await questionBank.getByRole('button', { name: 'Select all', exact: true }).click();
    await questionBank.getByRole('button', { name: 'Create worksheet', exact: true }).click();
    const naming = page.getByRole('dialog', { name: 'New worksheet', exact: true });
    await naming.getByRole('textbox', { name: 'Worksheet title' }).fill('Mixed practice');
    await naming.getByRole('button', { name: 'Start', exact: true }).click();
    await page.getByRole('region', { name: 'Mixed practice', exact: true }).waitFor();
    const updated = await call('question_bank_get', { moduleId: module });
    const mixed = Object.values(updated.attempts).find(attempt => attempt.title === 'Mixed practice');
    assert.deepEqual(mixed.questions.map(pin => pin.questionId), [firstMotion, secondMotion, forcesQuestion]);

    await page.getByRole('navigation', { name: 'breadcrumb' })
      .getByRole('button', { name: 'Questions', exact: true }).click();
    const worksheets = page.getByRole('region', { name: 'Worksheets', exact: true });
    await worksheets.getByRole('button', { name: 'Actions for Motion', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Delete worksheet', exact: true }).click();
    const confirm = page.getByRole('dialog', { name: 'Delete worksheet?', exact: true });
    await confirm.getByRole('button', { name: 'Delete worksheet', exact: true }).click();
    await worksheets.getByTitle('Motion', { exact: true }).waitFor({ state: 'detached' });
    await worksheets.getByTitle('Mixed practice', { exact: true }).waitFor();
    const remaining = Object.values((await call('question_bank_get', { moduleId: module })).attempts).filter(attempt => !attempt.deleted);
    assert.deepEqual(remaining.map(attempt => attempt.title), ['Mixed practice']);

    await worksheets.getByRole('button', { name: 'Resume Mixed practice', exact: true }).click();
    const mixedSheet = page.getByRole('region', { name: 'Mixed practice', exact: true });
    await mixedSheet.locator('.worksheet-answer-input').first().waitFor();
    assert.equal(await mixedSheet.getByRole('button', { name: /^Mark / }).count(), 0, 'marking waits for Finish');
    await page.getByRole('button', { name: 'Finish', exact: true }).click();
    await page.getByRole('dialog', { name: 'Finish worksheet?', exact: true }).getByRole('button', { name: 'Finish', exact: true }).click();
    // Full marks everywhere except one part of the first question.
    let marked = 0;
    for (let question = 0; question < 3; question++) {
      if (question) await page.getByRole('button', { name: 'Next question', exact: true }).click();
      const unmarked = mixedSheet.getByRole('button', { name: /^Mark / });
      await unmarked.first().waitFor();
      for (let left = await unmarked.count(); left > 0; left--, marked++) {
        const label = (await unmarked.first().getAttribute('aria-label')).replace('Mark ', '');
        await unmarked.first().click();
        const asking = page.getByRole('group', { name: `Total marks for ${label}`, exact: true });
        if (marked === 0) {
          await asking.getByRole('textbox', { name: 'Other total' }).fill('12');
          await page.keyboard.press('Enter');
        } else await asking.getByRole('button', { name: 'Out of 2', exact: true }).click();
        const score = marked === 0 ? '9 of 12 marks' : '2 of 2 marks';
        await page.getByRole('group', { name: `Marks for ${label}`, exact: true }).getByRole('button', { name: score, exact: true }).click();
        await mixedSheet.getByRole('button', { name: `${label}: ${score}`, exact: true }).waitFor();
      }
    }
    const total = `${9 + 2 * (marked - 1)}/${12 + 2 * (marked - 1)}`;
    await page.getByText(total, { exact: true }).waitFor();
    await page.getByRole('navigation', { name: 'breadcrumb' })
      .getByRole('button', { name: 'Questions', exact: true }).click();
    await worksheets.getByText(total, { exact: true }).waitFor();
    await worksheets.getByRole('button', { name: 'Review Mixed practice', exact: true }).waitFor();
    await worksheets.getByRole('button', { name: 'Actions for Mixed practice', exact: true }).click();
    await page.getByRole('menuitem', { name: 'Practise lost marks', exact: true }).click();
    await page.getByRole('region', { name: 'Practice: Mixed practice', exact: true }).waitFor();
    const practice = Object.values((await call('question_bank_get', { moduleId: module })).attempts).find(attempt => attempt.title === 'Practice: Mixed practice');
    assert.deepEqual(practice.questions.map(pin => pin.questionId), [firstMotion]);
    assert.equal(Object.keys((await call('worksheet_marks', { moduleId: module })).scores).length, marked);
  } finally {await browser?.close();await server?.close();child.stdin.end();await new Promise(resolve=>child.on('exit',resolve));}
});
