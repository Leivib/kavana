// Experiments only: Chrome's speech recognition in Hebrew, kept running until stop().
// Chrome sends the sound to Google to turn it into words.

export const speechSupported = () => !!(window.SpeechRecognition || window.webkitSpeechRecognition);

/**
 * onWords(words): all words heard so far (final ones plus the current guess).
 * onStatus(text): plain status line. onFatal(text): stopped for good (e.g. no permission).
 */
export function createListener({ onWords, onStatus, onFatal }) {
  const SR = window.SpeechRecognition || window.webkitSpeechRecognition;
  let rec = null, running = false, finals = [], heardCount = 0, restarts = 0, lastStart = 0, restartTimer = 0;
  let lastWords = [], lastError = null, errorAt = 0, errorCount = 0;

  function begin() {
    rec = new SR();
    rec.lang = 'he-IL';
    rec.continuous = true;
    rec.interimResults = true;
    rec.maxAlternatives = 1;
    rec.onresult = (e) => {
      let interim = '';
      for (let i = e.resultIndex; i < e.results.length; i++) {
        const t = e.results[i][0].transcript;
        if (e.results[i].isFinal) { const ws = t.split(/\s+/).filter(Boolean); finals.push(...ws); heardCount += ws.length; }
        else interim += ' ' + t;
      }
      if (finals.length > 400) finals = finals.slice(-200);
      const all = [...finals, ...interim.split(/\s+/).filter(Boolean)];
      if (all.length) lastWords = all.slice(-40);
      onWords(all);
    };
    rec.onerror = (e) => {
      if (e.error !== 'no-speech' && e.error !== 'aborted') { lastError = e.error; errorAt = Date.now(); errorCount++; }
      if (e.error === 'not-allowed' || e.error === 'service-not-allowed') {
        running = false;
        onFatal('The microphone is blocked. Tap the lock icon next to the web address, allow the microphone, and try again.');
      } else if (e.error === 'network') {
        onStatus('No internet: Chrome needs the internet to hear words. Trying again…');
      } else if (e.error === 'audio-capture') {
        running = false;
        onFatal('No microphone found, or another app is using it.');
      } else if (e.error === 'language-not-supported') {
        running = false;
        onFatal("This phone's Chrome can't listen in Hebrew.");
      } else if (e.error !== 'no-speech' && e.error !== 'aborted') {
        onStatus(`Listening had a problem (${e.error}). Trying again…`);
      }
      // 'no-speech' and 'aborted' are normal: it restarts on 'end'
    };
    rec.onend = () => {
      if (!running) return;
      // Chrome stops after a pause; start again (wait a bit if it keeps stopping at once)
      restarts++;
      const quick = Date.now() - lastStart < 1000;
      restartTimer = setTimeout(() => { if (running) safeStart(); }, quick ? 800 : 50);
    };
    safeStart();
  }
  function safeStart() {
    lastStart = Date.now();
    try {
      rec.start();
      if (Date.now() - errorAt > 6000) onStatus('Listening…'); // leave a problem message up long enough to read
    } catch { /* already started */ }
  }
  return {
    start() { running = true; finals = []; heardCount = 0; restarts = 0; begin(); },
    stop() {
      running = false;
      clearTimeout(restartTimer);
      try { rec?.abort(); } catch { /* ignore */ }
      rec = null;
    },
    get restarts() { return restarts; },
    /** final (not guessed) words heard in this run */
    get heardCount() { return heardCount; },
    /** the last ~40 words heard (final or guessed), to see what it understood */
    get lastWords() { return lastWords; },
    get lastError() { return lastError; },
    get errorCount() { return errorCount; },
  };
}
