// Keep the static example until the real editor has loaded and laid out.
const desk = document.querySelector("[data-demo]");
const fallback = desk.querySelector("[data-static]");
const title = desk.querySelector("h2");
let frame;

function loadEditor() {
  if (frame) return;
  frame = document.createElement("iframe");
  frame.className = "study-frame";
  frame.title = "Try the Memnoter editor";
  frame.src = "editor/marketing-demo.html";
  frame.setAttribute("sandbox", "allow-scripts allow-same-origin");
  fallback.after(frame);
}

const phases = new Map([
  ["writing", "Finish the note."],
  ["review", "Recall the answer."],
  ["graded", "See what’s next."],
]);

window.addEventListener("message", (event) => {
  if (!frame || event.source !== frame.contentWindow || event.origin !== location.origin || event.data?.demo !== "memnoter") return;
  const copy = phases.get(event.data.phase);
  if (!copy) return;
  const show = () => {
    fallback.hidden = true;
    frame.dataset.ready = "";
    desk.dataset.demo = event.data.phase;
    title.textContent = copy;
  };
  // Don't take the no-JavaScript disclosure away while someone is using it.
  if (fallback.contains(document.activeElement)) {
    fallback.addEventListener("focusout", show, { once: true });
  } else {
    show();
  }
});

desk.addEventListener("pointerdown", loadEditor, { once: true });
desk.addEventListener("focusin", loadEditor, { once: true });
const loadAtIdle = () => {
  if ("requestIdleCallback" in window) requestIdleCallback(loadEditor, { timeout: 1500 });
  else setTimeout(loadEditor, 0);
};
if ("IntersectionObserver" in window) {
  const observer = new IntersectionObserver((entries) => {
    if (!entries.some((entry) => entry.isIntersecting)) return;
    observer.disconnect();
    loadAtIdle();
  }, { rootMargin: "160px" });
  observer.observe(desk);
} else {
  window.addEventListener("load", loadAtIdle, { once: true });
}

const heroDownload = document.querySelector("[data-hero-download]");
const headerDownload = document.querySelector("[data-header-download]");
const header = headerDownload.closest(".header");
const ua = navigator.userAgent;
const platform = navigator.userAgentData?.platform || navigator.platform;
const appleMobile = /iPhone|iPad|iPod/i.test(ua) || (/Mac/i.test(platform) && navigator.maxTouchPoints > 1);
if (appleMobile) {
  const appStore = document.querySelector('[data-platform="ios"]');
  heroDownload.href = appStore.href;
  heroDownload.querySelector("[data-download-label]").textContent = "Download on the App Store";
  document.querySelector("[data-other-downloads]").hidden = false;
  appStore.hidden = true;
} else if (!/Android/.test(ua)) {
  const key = /Win/i.test(platform) ? "windows" : /Mac/i.test(platform) ? "mac" : /Linux/i.test(platform) ? "linux" : "";
  if (key) {
    // Reduced Linux user agents can say x86_64 even on ARM. Prefer explicit
    // client hints and keep the platform chooser for unknown architectures.
    function selectInstaller(target) {
      heroDownload.href = headerDownload.href = document.querySelector(`[data-platform="${target}"]`).href;
    }
    if (key === "windows") selectInstaller(key);
    else if (navigator.userAgentData?.getHighEntropyValues) {
      navigator.userAgentData.getHighEntropyValues(["architecture", "bitness"]).then(({ architecture, bitness }) => {
        if (key === "linux") {
          if (architecture === "x86" && bitness === "64") selectInstaller(key);
        } else if (architecture === "arm" || architecture === "x86") {
          selectInstaller(architecture === "arm" ? "mac-arm" : "mac-intel");
        }
      }).catch(() => {});
    } else if (key === "linux" && /x86_64|amd64/i.test(platform)) {
      selectInstaller(key);
    }
    heroDownload.querySelector("[data-download-label]").textContent =
      { mac: "Download for Mac", windows: "Download for Windows", linux: "Download for Linux" }[key];
    document.querySelector("[data-other-downloads]").hidden = false;
  }
}
headerDownload.href = heroDownload.href;

function syncHeaderDownload() {
  headerDownload.hidden = heroDownload.getBoundingClientRect().bottom > header.getBoundingClientRect().bottom;
}

window.addEventListener("scroll", syncHeaderDownload, { passive: true });
window.addEventListener("resize", syncHeaderDownload);
syncHeaderDownload();

const controls = document.querySelector(".deck-controls");
if (controls) {
  const deck = document.querySelector(".cards");
  const cards = deck.querySelectorAll("article");
  const [previous, next] = controls.querySelectorAll("button");
  let index = 0;

  function showCard(offset) {
    deck.dataset.direction = offset < 0 ? "previous" : "next";
    cards[index].querySelector("details").open = false;
    index = (index + offset + cards.length) % cards.length;
    cards.forEach((card, i) => { card.hidden = i !== index; });
    controls.querySelector("span").textContent = `${index + 1} of ${cards.length}`;
  }

  previous.addEventListener("click", () => showCard(-1));
  next.addEventListener("click", () => showCard(1));
  showCard(0);
  controls.hidden = false;
}

const flip = document.querySelector(".flip");
if (flip) {
  flip.disabled = false;
  flip.addEventListener("click", () => {
    const showAnswer = flip.getAttribute("aria-pressed") !== "true";
    flip.setAttribute("aria-pressed", String(showAnswer));
    flip.setAttribute("aria-label", showAnswer
      ? "Saturn. Flip back to the question."
      : "Name this planet with wide rings around its middle. Flip to reveal the answer.");
  });

  const stack = flip.closest(".stack");
  const tilt = window.matchMedia("(hover: hover) and (prefers-reduced-motion: no-preference)");
  stack.addEventListener("pointermove", (event) => {
    if (!tilt.matches) return;
    const bounds = stack.getBoundingClientRect();
    stack.style.setProperty("--yaw", (event.clientX - bounds.left) / bounds.width * 24 - 12 + "deg");
    stack.style.setProperty("--pitch", 10 - (event.clientY - bounds.top) / bounds.height * 20 + "deg");
  });
  stack.addEventListener("pointerleave", () => {
    stack.style.removeProperty("--yaw");
    stack.style.removeProperty("--pitch");
  });
}
