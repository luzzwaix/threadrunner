/**
 * ThreadRunner's asset-free WebAudio layer.
 *
 * Audio is deliberately lazy: constructing/importing this module never creates
 * an AudioContext. Call `unlock()` directly from a pointer or keyboard handler.
 * `startMusic()` may be called earlier; it records intent and starts only after
 * that user gesture has successfully unlocked audio.
 */

export const AUDIO_CUES = [
  "lane",
  "jump",
  "land",
  "echo",
  "combo",
  "near_miss",
  "cat_warn",
  "cat_pounce",
  "laser_warn",
  "laser_sweep",
  "drama_burst",
  "reply_impact",
  "alien_pulse",
  "shield",
  "shield_break",
  "collision",
  "death",
  "mutation",
  "button",
  "restart",
] as const;

export type AudioCue = (typeof AUDIO_CUES)[number];

export interface AudioPreferences {
  muted: boolean;
  musicVolume: number;
  sfxVolume: number;
}

/**
 * Narrow extension point for procedural music renderers.
 *
 * The destination is the existing preference-controlled music bus, so an
 * adaptive renderer inherits the same mute and volume behavior as the legacy
 * ambience without creating a second AudioContext.
 */
export interface AudioMusicOutput {
  context: AudioContext;
  destination: AudioNode;
}

export type AudioMusicOutputObserver = (output: AudioMusicOutput | null) => void;

type AudioContextConstructor = typeof AudioContext;

interface AudioBuses {
  master: GainNode;
  music: GainNode;
  sfx: GainNode;
  limiter: DynamicsCompressorNode;
}

const STORAGE_KEY = "threadrunner.audio.v1";
const MAX_SFX_VOICES = 28;
const MIN_GAIN = 0.0001;
const DEFAULT_PREFERENCES: AudioPreferences = {
  muted: false,
  musicVolume: 0.4,
  sfxVolume: 0.86,
};

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
}

function perceptualGain(value: number): number {
  const normalized = clamp01(value);
  return normalized * normalized;
}

function loadPreferences(): AudioPreferences {
  if (typeof window === "undefined") return { ...DEFAULT_PREFERENCES };

  try {
    const raw = window.localStorage.getItem(STORAGE_KEY);
    if (!raw) return { ...DEFAULT_PREFERENCES };

    const saved = JSON.parse(raw) as Partial<AudioPreferences>;
    return {
      muted: typeof saved.muted === "boolean" ? saved.muted : DEFAULT_PREFERENCES.muted,
      musicVolume:
        typeof saved.musicVolume === "number"
          ? clamp01(saved.musicVolume)
          : DEFAULT_PREFERENCES.musicVolume,
      sfxVolume:
        typeof saved.sfxVolume === "number"
          ? clamp01(saved.sfxVolume)
          : DEFAULT_PREFERENCES.sfxVolume,
    };
  } catch {
    return { ...DEFAULT_PREFERENCES };
  }
}

function getAudioContextConstructor(): AudioContextConstructor | null {
  if (typeof window === "undefined") return null;

  const extendedWindow = window as Window & {
    webkitAudioContext?: AudioContextConstructor;
  };
  return window.AudioContext ?? extendedWindow.webkitAudioContext ?? null;
}

export class ThreadRunnerAudio {
  private context: AudioContext | null = null;
  private buses: AudioBuses | null = null;
  private noiseBuffer: AudioBuffer | null = null;
  private preferences = loadPreferences();
  private musicWanted = false;
  private musicSources: AudioScheduledSourceNode[] = [];
  private activeSfxVoices = 0;
  private readonly lastCueAt = new Map<AudioCue, number>();
  private readonly musicOutputObservers = new Set<AudioMusicOutputObserver>();

  /** True only while a context is available and currently running. */
  get unlocked(): boolean {
    return this.context?.state === "running";
  }

  get musicRequested(): boolean {
    return this.musicWanted;
  }

  getPreferences(): Readonly<AudioPreferences> {
    return { ...this.preferences };
  }

  /**
   * Observes the shared, preference-controlled music output. Subscribing is
   * inert and never creates or resumes an AudioContext. The observer receives
   * `null` during disposal so external graphs can release their nodes.
   */
  observeMusicOutput(observer: AudioMusicOutputObserver): () => void {
    this.musicOutputObservers.add(observer);
    observer(this.getMusicOutput());
    return () => this.musicOutputObservers.delete(observer);
  }

  /**
   * Must be invoked from a user gesture (pointer, key, or touch event).
   * Repeated calls are safe and resume a browser-suspended context.
   */
  async unlock(): Promise<boolean> {
    const Constructor = getAudioContextConstructor();
    if (!Constructor) return false;

    if (!this.context || this.context.state === "closed") {
      this.context = new Constructor({ latencyHint: "interactive" });
      this.createBuses(this.context);
    }

    if (this.context.state !== "running") {
      try {
        await this.context.resume();
      } catch {
        return false;
      }
    }

    this.applyPreferences(true);
    this.notifyMusicOutputObservers();
    if (this.musicWanted && !this.preferences.muted) this.startMusicGraph();
    return this.context.state === "running";
  }

  /**
   * Optional convenience for apps that want a one-shot global unlock hook.
   * Returns a cleanup function. It creates no context until the gesture fires.
   */
  installGestureUnlock(target?: EventTarget): () => void {
    const eventTarget = target ?? (typeof window !== "undefined" ? window : null);
    if (!eventTarget) return () => undefined;

    let active = true;
    const cleanup = () => {
      if (!active) return;
      active = false;
      eventTarget.removeEventListener("pointerdown", handleGesture);
      eventTarget.removeEventListener("keydown", handleGesture);
    };
    const handleGesture: EventListener = () => {
      cleanup();
      void this.unlock();
    };

    eventTarget.addEventListener("pointerdown", handleGesture, { passive: true });
    eventTarget.addEventListener("keydown", handleGesture);
    return cleanup;
  }

  /** Requests the continuous ambience. It starts only after audio is unlocked. */
  startMusic(): boolean {
    this.musicWanted = true;
    if (!this.unlocked || this.preferences.muted) return false;
    this.startMusicGraph();
    return this.musicSources.length > 0;
  }

  stopMusic(): void {
    this.musicWanted = false;
    this.stopMusicGraph();
  }

  /** Plays one named cue. Returns false when audio is locked, muted, or throttled. */
  play(cue: AudioCue, intensity = 1): boolean {
    const context = this.context;
    if (!context || !this.buses || context.state !== "running" || this.preferences.muted) {
      return false;
    }

    const now = context.currentTime;
    const previous = this.lastCueAt.get(cue) ?? -Infinity;
    const minimumGap = cue === "echo" || cue === "lane" ? 0.025 : 0.045;
    if (now - previous < minimumGap) return false;
    this.lastCueAt.set(cue, now);

    const level = Math.min(1.35, Math.max(0.15, intensity));
    this.renderCue(cue, now + 0.002, level);
    return true;
  }

  setMuted(muted: boolean): void {
    if (this.preferences.muted === muted) return;
    this.preferences.muted = muted;
    this.persistPreferences();
    this.applyPreferences();

    if (muted) {
      this.stopMusicGraph();
    } else if (this.musicWanted && this.unlocked) {
      this.startMusicGraph();
    }
  }

  toggleMuted(): boolean {
    this.setMuted(!this.preferences.muted);
    return this.preferences.muted;
  }

  setMusicVolume(volume: number): number {
    this.preferences.musicVolume = clamp01(volume);
    this.persistPreferences();
    this.applyPreferences();
    return this.preferences.musicVolume;
  }

  setSfxVolume(volume: number): number {
    this.preferences.sfxVolume = clamp01(volume);
    this.persistPreferences();
    this.applyPreferences();
    return this.preferences.sfxVolume;
  }

  async dispose(): Promise<void> {
    this.musicWanted = false;
    this.stopMusicGraph();
    this.lastCueAt.clear();
    this.activeSfxVoices = 0;
    this.noiseBuffer = null;
    this.buses = null;
    this.notifyMusicOutputObservers();

    const context = this.context;
    this.context = null;
    if (context && context.state !== "closed") {
      try {
        await context.close();
      } catch {
        // Some mobile browsers close the context themselves when a page hides.
      }
    }
  }

  private createBuses(context: AudioContext): void {
    const master = context.createGain();
    const music = context.createGain();
    const sfx = context.createGain();
    const limiter = context.createDynamicsCompressor();

    limiter.threshold.setValueAtTime(-12, context.currentTime);
    limiter.knee.setValueAtTime(9, context.currentTime);
    limiter.ratio.setValueAtTime(4, context.currentTime);
    limiter.attack.setValueAtTime(0.004, context.currentTime);
    limiter.release.setValueAtTime(0.16, context.currentTime);

    music.connect(master);
    sfx.connect(master);
    master.connect(limiter).connect(context.destination);
    this.buses = { master, music, sfx, limiter };
  }

  private getMusicOutput(): AudioMusicOutput | null {
    if (!this.context || !this.buses || this.context.state === "closed") return null;
    return { context: this.context, destination: this.buses.music };
  }

  private notifyMusicOutputObservers(): void {
    const output = this.getMusicOutput();
    for (const observer of this.musicOutputObservers) observer(output);
  }

  private applyPreferences(immediate = false): void {
    if (!this.context || !this.buses) return;

    const now = this.context.currentTime;
    const values: Array<[AudioParam, number]> = [
      [this.buses.master.gain, this.preferences.muted ? 0 : 0.92],
      [this.buses.music.gain, perceptualGain(this.preferences.musicVolume) * 0.78],
      [this.buses.sfx.gain, Math.min(1.16, perceptualGain(this.preferences.sfxVolume) * 1.16)],
    ];

    for (const [parameter, value] of values) {
      parameter.cancelScheduledValues(now);
      if (immediate) parameter.setValueAtTime(value, now);
      else parameter.setTargetAtTime(value, now, 0.025);
    }
  }

  private persistPreferences(): void {
    if (typeof window === "undefined") return;
    try {
      window.localStorage.setItem(STORAGE_KEY, JSON.stringify(this.preferences));
    } catch {
      // Storage may be unavailable in private/embedded contexts; audio still works.
    }
  }

  private startMusicGraph(): void {
    const context = this.context;
    const musicBus = this.buses?.music;
    if (!context || !musicBus || context.state !== "running" || this.musicSources.length > 0) {
      return;
    }

    const now = context.currentTime;
    const mix = context.createGain();
    mix.gain.setValueAtTime(0.62, now);
    mix.connect(musicBus);

    const bass = context.createOscillator();
    const bassGain = context.createGain();
    bass.type = "triangle";
    bass.frequency.setValueAtTime(55, now);
    bass.detune.setValueAtTime(-4, now);
    bassGain.gain.setValueAtTime(0.035, now);
    bass.connect(bassGain).connect(mix);

    const drone = context.createOscillator();
    const droneGain = context.createGain();
    drone.type = "sine";
    drone.frequency.setValueAtTime(82.41, now);
    drone.detune.setValueAtTime(3, now);
    droneGain.gain.setValueAtTime(0.022, now);
    drone.connect(droneGain).connect(mix);

    const pulse = context.createOscillator();
    const pulseGain = context.createGain();
    pulse.type = "triangle";
    pulse.frequency.setValueAtTime(110, now);
    pulseGain.gain.setValueAtTime(0.011, now);
    pulse.connect(pulseGain).connect(mix);

    const pulseLfo = context.createOscillator();
    const pulseDepth = context.createGain();
    pulseLfo.type = "sine";
    pulseLfo.frequency.setValueAtTime(0.72, now);
    pulseDepth.gain.setValueAtTime(0.0095, now);
    pulseLfo.connect(pulseDepth).connect(pulseGain.gain);

    const air = context.createBufferSource();
    const airFilter = context.createBiquadFilter();
    const airGain = context.createGain();
    air.buffer = this.getNoiseBuffer(context);
    air.loop = true;
    airFilter.type = "lowpass";
    airFilter.frequency.setValueAtTime(720, now);
    airFilter.Q.setValueAtTime(0.7, now);
    airGain.gain.setValueAtTime(0.012, now);
    air.connect(airFilter).connect(airGain).connect(mix);

    const sources: AudioScheduledSourceNode[] = [bass, drone, pulse, pulseLfo, air];
    this.musicSources = sources;
    for (const source of sources) source.start(now);
  }

  private stopMusicGraph(): void {
    const sources = this.musicSources;
    this.musicSources = [];
    for (const source of sources) {
      try {
        source.stop();
      } catch {
        // A source may already have stopped during context teardown.
      }
      source.disconnect();
    }
  }

  private getNoiseBuffer(context: AudioContext): AudioBuffer {
    if (this.noiseBuffer) return this.noiseBuffer;

    const frameCount = Math.max(1, Math.floor(context.sampleRate * 2));
    const buffer = context.createBuffer(1, frameCount, context.sampleRate);
    const data = buffer.getChannelData(0);
    let brown = 0;
    for (let index = 0; index < frameCount; index += 1) {
      const white = Math.random() * 2 - 1;
      brown = (brown + 0.025 * white) / 1.025;
      data[index] = Math.max(-1, Math.min(1, brown * 3.2));
    }
    this.noiseBuffer = buffer;
    return buffer;
  }

  private reserveVoice(): boolean {
    if (this.activeSfxVoices >= MAX_SFX_VOICES) return false;
    this.activeSfxVoices += 1;
    return true;
  }

  private releaseVoice(source: AudioScheduledSourceNode): void {
    source.onended = () => {
      this.activeSfxVoices = Math.max(0, this.activeSfxVoices - 1);
      source.disconnect();
    };
  }

  private tone(
    when: number,
    duration: number,
    startFrequency: number,
    endFrequency: number,
    volume: number,
    type: OscillatorType = "sine",
  ): void {
    const context = this.context;
    const output = this.buses?.sfx;
    if (!context || !output || !this.reserveVoice()) return;

    const oscillator = context.createOscillator();
    const envelope = context.createGain();
    const end = when + duration;
    const attackEnd = when + Math.min(0.012, duration * 0.2);

    oscillator.type = type;
    oscillator.frequency.setValueAtTime(Math.max(1, startFrequency), when);
    oscillator.frequency.exponentialRampToValueAtTime(Math.max(1, endFrequency), end);
    envelope.gain.setValueAtTime(MIN_GAIN, when);
    envelope.gain.exponentialRampToValueAtTime(Math.max(MIN_GAIN * 2, volume), attackEnd);
    envelope.gain.exponentialRampToValueAtTime(MIN_GAIN, end);
    oscillator.connect(envelope).connect(output);

    this.releaseVoice(oscillator);
    oscillator.start(when);
    oscillator.stop(end + 0.015);
  }

  private noise(
    when: number,
    duration: number,
    volume: number,
    filterType: BiquadFilterType,
    frequency: number,
    startRate = 1,
    endRate = startRate,
  ): void {
    const context = this.context;
    const output = this.buses?.sfx;
    if (!context || !output || !this.reserveVoice()) return;

    const source = context.createBufferSource();
    const filter = context.createBiquadFilter();
    const envelope = context.createGain();
    const end = when + duration;
    const attackEnd = when + Math.min(0.008, duration * 0.14);

    source.buffer = this.getNoiseBuffer(context);
    source.loop = true;
    source.playbackRate.setValueAtTime(Math.max(0.1, startRate), when);
    source.playbackRate.exponentialRampToValueAtTime(Math.max(0.1, endRate), end);
    filter.type = filterType;
    filter.frequency.setValueAtTime(frequency, when);
    filter.Q.setValueAtTime(filterType === "bandpass" ? 1.6 : 0.75, when);
    envelope.gain.setValueAtTime(MIN_GAIN, when);
    envelope.gain.exponentialRampToValueAtTime(Math.max(MIN_GAIN * 2, volume), attackEnd);
    envelope.gain.exponentialRampToValueAtTime(MIN_GAIN, end);
    source.connect(filter).connect(envelope).connect(output);

    this.releaseVoice(source);
    source.start(when);
    source.stop(end + 0.012);
  }

  private renderCue(cue: AudioCue, now: number, level: number): void {
    switch (cue) {
      case "lane":
        this.tone(now, 0.075, 215, 345, 0.038 * level, "triangle");
        this.noise(now, 0.06, 0.01 * level, "highpass", 2050, 0.82, 1.24);
        break;
      case "jump":
        this.tone(now, 0.18, 165, 510, 0.065 * level, "triangle");
        this.noise(now, 0.1, 0.014 * level, "highpass", 2100, 0.7, 1.4);
        break;
      case "land":
        this.tone(now, 0.11, 98, 48, 0.07 * level, "sine");
        this.noise(now, 0.085, 0.05 * level, "lowpass", 420, 1.2, 0.65);
        break;
      case "echo":
        this.tone(now, 0.13, 680, 1110, 0.071 * level, "sine");
        this.tone(now + 0.05, 0.12, 1040, 1580, 0.047 * level, "triangle");
        break;
      case "combo":
        this.tone(now, 0.105, 523.25, 659.25, 0.049 * level, "triangle");
        this.tone(now + 0.065, 0.105, 659.25, 880, 0.052 * level, "triangle");
        this.tone(now + 0.13, 0.15, 880, 1318.5, 0.058 * level, "sine");
        break;
      case "near_miss":
        this.noise(now, 0.19, 0.05 * level, "highpass", 2500, 0.65, 1.75);
        this.tone(now, 0.15, 760, 1180, 0.023 * level, "sine");
        break;
      case "cat_warn":
        this.tone(now, 0.14, 475, 305, 0.048 * level, "triangle");
        this.tone(now + 0.1, 0.13, 320, 520, 0.043 * level, "triangle");
        break;
      case "cat_pounce":
        this.noise(now, 0.15, 0.055 * level, "bandpass", 820, 1.25, 0.62);
        this.tone(now, 0.2, 225, 82, 0.07 * level, "sawtooth");
        break;
      case "laser_warn":
        this.tone(now, 0.075, 920, 1130, 0.048 * level, "square");
        this.tone(now + 0.11, 0.095, 1080, 1370, 0.051 * level, "square");
        break;
      case "laser_sweep":
        this.noise(now, 0.3, 0.038 * level, "highpass", 3150, 1.65, 0.58);
        this.tone(now, 0.28, 1460, 510, 0.064 * level, "sawtooth");
        this.tone(now + 0.045, 0.22, 730, 1280, 0.036 * level, "square");
        break;
      case "drama_burst":
        this.noise(now, 0.19, 0.065 * level, "bandpass", 1050, 0.7, 1.25);
        this.tone(now, 0.18, 145, 245, 0.058 * level, "sawtooth");
        break;
      case "reply_impact":
        this.tone(now, 0.16, 112, 47, 0.082 * level, "triangle");
        this.noise(now, 0.11, 0.065 * level, "lowpass", 510, 1.15, 0.6);
        break;
      case "alien_pulse":
        this.tone(now, 0.34, 78, 52, 0.06 * level, "sine");
        this.tone(now + 0.035, 0.28, 610, 345, 0.032 * level, "sine");
        break;
      case "shield":
        this.tone(now, 0.22, 330, 660, 0.066 * level, "sine");
        this.tone(now + 0.07, 0.24, 660, 990, 0.049 * level, "triangle");
        this.noise(now, 0.24, 0.023 * level, "highpass", 3300, 0.8, 1.5);
        break;
      case "shield_break":
        this.noise(now, 0.21, 0.082 * level, "highpass", 2400, 1.45, 0.48);
        this.tone(now, 0.18, 910, 170, 0.074 * level, "triangle");
        this.tone(now + 0.035, 0.24, 1460, 390, 0.045 * level, "sine");
        break;
      case "collision":
        this.noise(now, 0.24, 0.135 * level, "lowpass", 1040, 1.35, 0.46);
        this.tone(now, 0.28, 126, 34, 0.145 * level, "sawtooth");
        this.tone(now + 0.015, 0.19, 66, 31, 0.07 * level, "sine");
        break;
      case "death":
        this.tone(now, 0.7, 196, 43, 0.085 * level, "triangle");
        this.tone(now + 0.06, 0.62, 73, 35, 0.072 * level, "sine");
        this.noise(now, 0.28, 0.045 * level, "lowpass", 560, 0.9, 0.45);
        break;
      case "mutation":
        this.tone(now, 0.72, 82.41, 55, 0.088 * level, "sine");
        this.tone(now, 0.25, 164.81, 329.63, 0.078 * level, "triangle");
        this.tone(now + 0.13, 0.3, 246.94, 493.88, 0.08 * level, "sine");
        this.tone(now + 0.28, 0.48, 369.99, 987.77, 0.094 * level, "sine");
        this.noise(now + 0.1, 0.58, 0.031 * level, "highpass", 2900, 0.62, 1.48);
        break;
      case "button":
        this.tone(now, 0.065, 390, 525, 0.032 * level, "sine");
        break;
      case "restart":
        this.tone(now, 0.16, 170, 360, 0.055 * level, "triangle");
        this.tone(now + 0.09, 0.17, 360, 620, 0.036 * level, "sine");
        break;
    }
  }
}

/** Shared instance for the game. It is inert until `unlock()` is called. */
export const threadRunnerAudio = new ThreadRunnerAudio();
