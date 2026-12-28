// On the computer a PDF opens at its pane's full width whatever zoom was saved.
// Zoomed out fully, the page sits between two half-page writing margins.
export async function zoomPdfOut(scope) {
  const out = scope.getByRole('button', { name: 'Zoom out', exact: true });
  const label = scope.getByLabel('Zoom level');
  while (await out.isEnabled()) {
    const before = await label.textContent();
    await out.click();
    await label.filter({ hasNotText: before }).waitFor();
  }
  // Each step draws every page again, and new text drops a selection made on the
  // old. A canvas takes its new size only once that zoom's text is in place.
  await scope.locator('.pdf-viewport').evaluate(viewport => new Promise(resolve => {
    const check = () => {
      const canvases = [...viewport.querySelectorAll('.pdf-page canvas')];
      const drawn = canvases.length > 0 && canvases.every(canvas =>
        Math.abs(canvas.width - canvas.closest('.pdf-page').getBoundingClientRect().width * devicePixelRatio) <= 1);
      if (drawn) resolve(); else requestAnimationFrame(check);
    };
    check();
  }));
}
