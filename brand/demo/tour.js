(() => {
  const byId = (id) => document.getElementById(id);
  const { duration, cues } = window.tourStory;
  const audio = byId('narration');
  const run = byId('run');
  const toggle = byId('toggle');
  const volume = byId('volume');
  const cc = byId('cc');
  const seek = byId('seek');
  const stage = byId('stage');
  const finish = byId('finish');
  const captions = byId('captions');
  const reduced = matchMedia('(prefers-reduced-motion: reduce)');
  let motion;
  let flight;
  let playing = false;
  let watching = false;
  let silent = false;
  let frame;
  let position = 0;
  let startTime;
  let beltOffset = 0;

  function mount() {
    motion?.destroy();
    stage.innerHTML = window.createFactory();
    motion = window.createMotion(stage, reduced.matches);
    motion.seek(position, position + beltOffset);
  }

  function icon(button, name, label) {
    button.querySelector('use').setAttribute('href', '#' + name + '-icon');
    button.title = label;
    button.setAttribute('aria-label', label);
  }

  function updateToggle() {
    if (position >= duration) icon(toggle, 'replay', 'Replay');
    else if (playing) icon(toggle, 'pause', 'Pause');
    else icon(toggle, 'play', 'Play');
  }

  function render(seconds) {
    position = Math.min(duration, Math.max(0, seconds));
    motion.seek(position, position + beltOffset);
    seek.value = position;
    seek.style.setProperty('--progress', position / duration * 100 + '%');
    const elapsed = '0:' + String(Math.floor(position)).padStart(2, '0');
    if (byId('time').textContent !== elapsed) {
      byId('time').textContent = elapsed;
      seek.setAttribute('aria-valuetext', elapsed + ' of 0:' + duration);
    }
    const text = cues.find(c => c.start <= position && c.end > position)?.text ?? '';
    if (captions.textContent !== text) captions.textContent = text;
    finish.hidden = position < (duration - 3.5);
    if (!finish.hidden) {
      finish.style.opacity = reduced.matches ? 1 : Math.min(1, (position - (duration - 3.5)) / 0.36);
    }
  }

  function pause() {
    playing = false;
    cancelAnimationFrame(frame);
    audio.pause();
    updateToggle();
  }

  function tick() {
    if (!playing) return;
    render(silent ? (performance.now() - startTime) / 1000 : audio.currentTime);
    if (position >= duration) pause();
    else frame = requestAnimationFrame(tick);
  }

  function jump(seconds) {
    render(seconds);
    if (!silent) audio.currentTime = position;
    startTime = performance.now() - position * 1000;
    if (position >= duration) pause();
    else updateToggle();
  }

  function play() {
    if (position >= duration) jump(0);
    playing = true;
    updateToggle();
    startTime = performance.now() - position * 1000;
    if (!silent) {
      audio.play().catch((error) => {
        if (!playing || error.name === 'AbortError') return;
        // Keep the tour usable if the audio file is unavailable or blocked.
        silent = true;
        startTime = performance.now() - position * 1000;
        cc.setAttribute('aria-pressed', 'true');
        captions.style.visibility = 'visible';
        volume.disabled = true;
        byId('notice').textContent = 'Narration unavailable. Playing with captions.';
      });
    }
    cancelAnimationFrame(frame);
    tick();
  }

  function togglePlayback() {
    if (playing) pause();
    else play();
  }

  // Measure both layouts so the same illustration grows from its actual position.
  function expand(active, animate) {
    const factory = byId('factory');
    const from = factory.getBoundingClientRect();
    flight?.cancel();
    watching = active;
    document.body.classList.toggle('watching', active);
    if (!animate || reduced.matches) return;
    const to = factory.getBoundingClientRect();
    flight = factory.animate([
      { transform: 'translate(' + (from.x - to.x) + 'px,' + (from.y - to.y) + 'px) scale(' + from.width / to.width + ')' },
      { transform: 'none' }
    ], { duration: active ? 520 : 250, easing: 'cubic-bezier(.32,.72,0,1)' });
  }

  function exit(animate) {
    pause();
    jump(0);
    expand(false, animate);
    run.focus({ preventScroll: true });
  }

  function start(event) {
    cancelAnimationFrame(frame);
    expand(true, event.detail > 0);
    toggle.focus({ preventScroll: true });
    play();
  }
  run.onclick = start;
  byId('exit').onclick = event => exit(event.detail > 0);
  stage.onclick = event => watching ? togglePlayback() : start(event);
  byId('again').onclick = () => {
    jump(0);
    toggle.focus({ preventScroll: true });
    play();
  };
  toggle.onclick = togglePlayback;
  volume.onclick = () => {
    audio.muted = !audio.muted;
    icon(volume, audio.muted ? 'mute' : 'volume', audio.muted ? 'Unmute' : 'Mute');
  };
  cc.onclick = () => {
    const enabled = cc.getAttribute('aria-pressed') !== 'true';
    cc.setAttribute('aria-pressed', String(enabled));
    captions.style.visibility = enabled ? 'visible' : 'hidden';
  };
  seek.oninput = () => jump(seek.valueAsNumber);
  audio.onended = () => {
    if (!watching || silent) return;
    render(duration);
    pause();
  };
  document.addEventListener('keydown', event => {
    if (!watching || event.altKey || event.metaKey || event.ctrlKey) return;
    if (event.key === 'Escape') exit(false);
    else if (event.key === 'ArrowLeft' || event.key === 'ArrowRight') {
      jump(position + (event.key === 'ArrowRight' ? 5 : -5));
    } else if (event.code === 'Space' && !event.target.closest('button, a')) {
      togglePlayback();
    } else return;
    event.preventDefault();
  });
  document.addEventListener('visibilitychange', () => {
    if (document.hidden && playing) pause();
  });
  reduced.addEventListener('change', () => {
    flight?.cancel();
    mount();
  });
  mount();
  // Run the conveyor briefly on the poster, then rest until Run.
  if (!reduced.matches) {
    const opened = performance.now();
    const feed = now => {
      beltOffset = Math.min(4.48, Math.max(0, now - opened) / 1000);
      motion.seek(0, beltOffset);
      if (beltOffset < 4.48 && !reduced.matches) frame = requestAnimationFrame(feed);
    };
    frame = requestAnimationFrame(feed);
  }
  run.disabled = false;
})();
