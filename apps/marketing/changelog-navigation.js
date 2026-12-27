const outline = document.querySelector('.release-outline');
const headings = [...document.querySelectorAll('[data-release-history] > .release > .release-heading > h2[id]')];

if (headings.length) {
  const links = headings.map(({ id, textContent }) => {
    const link = document.createElement('a');
    link.href = `#${encodeURIComponent(id)}`;
    const version = /^v(\d+)\.(\d+)\.(\d+)$/.exec(id);
    if (version && Number(version[3]) === 0) {
      link.dataset.size = Number(version[2]) === 0 ? 'major' : 'minor';
    }
    const label = document.createElement('span');
    label.textContent = textContent;
    link.append(label);
    return link;
  });
  outline.replaceChildren(...links);
  outline.hidden = false;

  let activeLink;
  let frame;
  function updateCurrentRelease() {
    frame = undefined;
    const readingLine = parseFloat(getComputedStyle(headings[0]).scrollMarginTop) + 1;
    let current = links[0];
    for (const [index, heading] of headings.entries()) {
      if (heading.getBoundingClientRect().top > readingLine) break;
      current = links[index];
    }
    if (current === activeLink) return;
    activeLink?.removeAttribute('aria-current');
    current.setAttribute('aria-current', 'location');
    activeLink = current;
    // The outline scrolls without a scroll bar, so keep the current release in it.
    const top = current.offsetTop - outline.clientHeight / 2;
    if (outline.scrollHeight > outline.clientHeight) outline.scrollTo({ top });
  }

  function scheduleUpdate() {
    frame ??= requestAnimationFrame(updateCurrentRelease);
  }

  updateCurrentRelease();
  window.addEventListener('scroll', scheduleUpdate, { passive: true });
  window.addEventListener('hashchange', scheduleUpdate);
  new ResizeObserver(scheduleUpdate).observe(document.querySelector('[data-release-history]'));
}
