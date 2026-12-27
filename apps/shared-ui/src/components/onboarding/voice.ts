// Recorded voiceover: one clip per step, named after the step id
// (assets/tour-voice/<id>.mp3, or .m4a/.wav), plus welcome.mp3 for the intro.
// A step without a clip falls back to reading time.
const clips = import.meta.glob<string>("../../assets/tour-voice/*.{mp3,m4a,wav}", { eager: true, query: "?url", import: "default" });

export function voiceFor(id: string) {
  return Object.entries(clips).find(([path]) => path.split("/").pop()!.replace(/\.\w+$/, "") === id)?.[1];
}

/** Plays a clip that follows the tour's pause and speed until stopped. */
export function playVoice(url: string, playback: () => { paused: boolean; speed: number }) {
  const audio = new Audio(url);
  audio.preservesPitch = true;
  let frame = 0, failed = false;
  const sync = () => {
    const { paused, speed } = playback();
    if (audio.playbackRate !== speed) audio.playbackRate = speed;
    if (paused && !audio.paused) audio.pause();
    else if (!paused && audio.paused && !audio.ended) void audio.play().catch(() => { failed = true; });
    if (!audio.ended && !failed) frame = requestAnimationFrame(sync);
  };
  sync();
  return {
    get done() { return audio.ended || failed || !!audio.error; },
    stop() { cancelAnimationFrame(frame); audio.pause(); },
  };
}
