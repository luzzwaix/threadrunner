import {
  threadRunnerAudio,
  type AudioMusicOutput,
  type AudioMusicOutputObserver,
} from "./audio";

const MIN_GAIN = 0.0001;
const CROSSFADE_SECONDS = 0.18;

export interface PhaseMusicWeights {
  ambient: number;
  pressure: number;
  collapse: number;
}

export interface AdaptiveMusicSnapshot extends PhaseMusicWeights {
  requested: boolean;
  boss: number;
  death: number;
  graphActive: boolean;
}

interface MusicGraph {
  context: AudioContext;
  master: GainNode;
  filter: BiquadFilterNode;
  ambient: GainNode;
  pressure: GainNode;
  collapse: GainNode;
  boss: GainNode;
  sources: AudioScheduledSourceNode[];
}

function clamp01(value: number): number {
  return Math.min(1, Math.max(0, Number.isFinite(value) ? value : 0));
}

function smoothParameter(
  parameter: AudioParam,
  value: number,
  now: number,
  duration = CROSSFADE_SECONDS,
): void {
  parameter.cancelScheduledValues(now);
  parameter.setTargetAtTime(value, now, Math.max(0.01, duration / 3));
}

function createNoiseBuffer(context: AudioContext): AudioBuffer {
  const frames = Math.max(1, Math.floor(context.sampleRate * 1.5));
  const buffer = context.createBuffer(1, frames, context.sampleRate);
  const samples = buffer.getChannelData(0);
  let state = 0x74687264;
  let brown = 0;

  for (let index = 0; index < frames; index += 1) {
    state = (Math.imul(state, 1664525) + 1013904223) >>> 0;
    const white = (state / 0xffffffff) * 2 - 1;
    brown = (brown + white * 0.035) / 1.035;
    samples[index] = Math.max(-1, Math.min(1, brown * 2.7));
  }
  return buffer;
}

function startOscillator(
  context: AudioContext,
  sources: AudioScheduledSourceNode[],
  type: OscillatorType,
  frequency: number,
): OscillatorNode {
  const oscillator = context.createOscillator();
  oscillator.type = type;
  oscillator.frequency.setValueAtTime(frequency, context.currentTime);
  oscillator.start();
  sources.push(oscillator);
  return oscillator;
}

function addAmbientLayer(graph: MusicGraph): void {
  const { context, ambient, sources } = graph;
  const now = context.currentTime;

  const droneFilter = context.createBiquadFilter();
  droneFilter.type = "lowpass";
  droneFilter.frequency.setValueAtTime(760, now);
  droneFilter.Q.setValueAtTime(0.8, now);
  droneFilter.connect(ambient);

  const root = startOscillator(context, sources, "sine", 55);
  const rootGain = context.createGain();
  rootGain.gain.setValueAtTime(0.105, now);
  root.connect(rootGain).connect(droneFilter);

  const fifth = startOscillator(context, sources, "triangle", 82.41);
  const fifthGain = context.createGain();
  fifthGain.gain.setValueAtTime(0.035, now);
  fifth.connect(fifthGain).connect(droneFilter);

  const breathing = startOscillator(context, sources, "sine", 0.075);
  const breathingDepth = context.createGain();
  breathingDepth.gain.setValueAtTime(0.018, now);
  breathing.connect(breathingDepth).connect(fifthGain.gain);

  const air = context.createBufferSource();
  const airFilter = context.createBiquadFilter();
  const airGain = context.createGain();
  air.buffer = createNoiseBuffer(context);
  air.loop = true;
  airFilter.type = "bandpass";
  airFilter.frequency.setValueAtTime(520, now);
  airFilter.Q.setValueAtTime(0.65, now);
  airGain.gain.setValueAtTime(0.026, now);
  air.connect(airFilter).connect(airGain).connect(ambient);
  air.start();
  sources.push(air);
}

function addPressureLayer(graph: MusicGraph): void {
  const { context, pressure, sources } = graph;
  const now = context.currentTime;

  const pulseFilter = context.createBiquadFilter();
  pulseFilter.type = "bandpass";
  pulseFilter.frequency.setValueAtTime(520, now);
  pulseFilter.Q.setValueAtTime(1.2, now);
  pulseFilter.connect(pressure);

  const pulse = startOscillator(context, sources, "triangle", 110);
  const pulseGain = context.createGain();
  pulseGain.gain.setValueAtTime(0.055, now);
  pulse.connect(pulseGain).connect(pulseFilter);

  const rhythm = startOscillator(context, sources, "square", 2.1);
  const rhythmDepth = context.createGain();
  rhythmDepth.gain.setValueAtTime(0.042, now);
  rhythm.connect(rhythmDepth).connect(pulseGain.gain);

  const threadTick = startOscillator(context, sources, "triangle", 220);
  const tickGain = context.createGain();
  tickGain.gain.setValueAtTime(0.018, now);
  threadTick.connect(tickGain).connect(pulseFilter);
}

function addCollapseLayer(graph: MusicGraph): void {
  const { context, collapse, sources } = graph;
  const now = context.currentTime;

  const bassFilter = context.createBiquadFilter();
  bassFilter.type = "lowpass";
  bassFilter.frequency.setValueAtTime(240, now);
  bassFilter.Q.setValueAtTime(1.45, now);
  bassFilter.connect(collapse);

  const bass = startOscillator(context, sources, "sawtooth", 41.2);
  const bassGain = context.createGain();
  bassGain.gain.setValueAtTime(0.075, now);
  bass.connect(bassGain).connect(bassFilter);

  const weight = startOscillator(context, sources, "sine", 1.17);
  const weightDepth = context.createGain();
  weightDepth.gain.setValueAtTime(0.032, now);
  weight.connect(weightDepth).connect(bassGain.gain);
}

function addBossLayer(graph: MusicGraph): void {
  const { context, boss, sources } = graph;
  const now = context.currentTime;

  const bossFilter = context.createBiquadFilter();
  bossFilter.type = "lowpass";
  bossFilter.frequency.setValueAtTime(980, now);
  bossFilter.Q.setValueAtTime(1.1, now);
  bossFilter.connect(boss);

  const root = startOscillator(context, sources, "triangle", 73.42);
  const rootGain = context.createGain();
  rootGain.gain.setValueAtTime(0.065, now);
  root.connect(rootGain).connect(bossFilter);

  const answer = startOscillator(context, sources, "sine", 146.83);
  const answerGain = context.createGain();
  answerGain.gain.setValueAtTime(0.025, now);
  answer.connect(answerGain).connect(bossFilter);

  const rhythm = startOscillator(context, sources, "square", 2.67);
  const rhythmDepth = context.createGain();
  rhythmDepth.gain.setValueAtTime(0.048, now);
  rhythm.connect(rhythmDepth).connect(rootGain.gain);
}

function createGraph(output: AudioMusicOutput): MusicGraph {
  const { context, destination } = output;
  const master = context.createGain();
  const filter = context.createBiquadFilter();
  const ambient = context.createGain();
  const pressure = context.createGain();
  const collapse = context.createGain();
  const boss = context.createGain();
  const sources: AudioScheduledSourceNode[] = [];
  const now = context.currentTime;

  master.gain.setValueAtTime(MIN_GAIN, now);
  filter.type = "lowpass";
  filter.frequency.setValueAtTime(3600, now);
  filter.Q.setValueAtTime(0.55, now);
  ambient.gain.setValueAtTime(MIN_GAIN, now);
  pressure.gain.setValueAtTime(MIN_GAIN, now);
  collapse.gain.setValueAtTime(MIN_GAIN, now);
  boss.gain.setValueAtTime(MIN_GAIN, now);

  ambient.connect(master);
  pressure.connect(master);
  collapse.connect(master);
  boss.connect(master);
  master.connect(filter).connect(destination);

  const graph: MusicGraph = {
    context,
    master,
    filter,
    ambient,
    pressure,
    collapse,
    boss,
    sources,
  };
  addAmbientLayer(graph);
  addPressureLayer(graph);
  addCollapseLayer(graph);
  addBossLayer(graph);
  return graph;
}

function playTone(
  graph: MusicGraph,
  when: number,
  duration: number,
  frequency: number,
  destination: AudioNode,
  volume: number,
): void {
  const { context } = graph;
  const oscillator = context.createOscillator();
  const envelope = context.createGain();
  const end = when + duration;
  oscillator.type = "triangle";
  oscillator.frequency.setValueAtTime(frequency, when);
  envelope.gain.setValueAtTime(MIN_GAIN, when);
  envelope.gain.exponentialRampToValueAtTime(volume, when + 0.018);
  envelope.gain.exponentialRampToValueAtTime(MIN_GAIN, end);
  oscillator.connect(envelope).connect(destination);
  oscillator.onended = () => {
    oscillator.disconnect();
    envelope.disconnect();
  };
  oscillator.start(when);
  oscillator.stop(end + 0.01);
}

/**
 * Lightweight adaptive soundtrack layered on ThreadRunner's single, lazily
 * unlocked AudioContext. Calling start/setters before a gesture is safe: the
 * graph is created only after `threadRunnerAudio.unlock()` succeeds.
 */
export class AdaptiveMusicController {
  private requested = false;
  private phaseWeights: PhaseMusicWeights = { ambient: 1, pressure: 0, collapse: 0 };
  private bossWeight = 0;
  private deathWeight = 0;
  private output: AudioMusicOutput | null = null;
  private graph: MusicGraph | null = null;
  private stopTimer: ReturnType<typeof setTimeout> | null = null;
  private readonly removeOutputObserver: () => void;

  constructor(observeOutput: (observer: AudioMusicOutputObserver) => () => void) {
    this.removeOutputObserver = observeOutput((output) => this.handleOutput(output));
  }

  start(): void {
    this.requested = true;
    if (this.stopTimer !== null) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    if (this.output && !this.graph) this.graph = createGraph(this.output);
    this.syncGraph();
  }

  stop(immediate = false): void {
    this.requested = false;
    const graph = this.graph;
    if (!graph) return;
    if (immediate) {
      if (this.stopTimer !== null) {
        clearTimeout(this.stopTimer);
        this.stopTimer = null;
      }
      this.destroyGraph();
      return;
    }
    smoothParameter(graph.master.gain, MIN_GAIN, graph.context.currentTime, 0.12);
    if (this.stopTimer !== null) clearTimeout(this.stopTimer);
    this.stopTimer = setTimeout(() => {
      this.stopTimer = null;
      if (!this.requested) this.destroyGraph();
    }, 180);
  }

  setPhaseWeights(weights: PhaseMusicWeights): void {
    const ambient = clamp01(weights.ambient);
    const pressure = clamp01(weights.pressure);
    const collapse = clamp01(weights.collapse);
    const total = Math.max(1, ambient + pressure + collapse);
    this.phaseWeights = {
      ambient: ambient / total,
      pressure: pressure / total,
      collapse: collapse / total,
    };
    this.syncGraph();
  }

  setBoss(activeOrWeight: boolean | number): void {
    this.bossWeight = typeof activeOrWeight === "boolean" ? Number(activeOrWeight) : clamp01(activeOrWeight);
    this.syncGraph();
  }

  setDeath(activeOrWeight: boolean | number): void {
    this.deathWeight = typeof activeOrWeight === "boolean" ? Number(activeOrWeight) : clamp01(activeOrWeight);
    this.syncGraph();
  }

  /** Emphasizes a boss telegraph without starting a scheduler or timer loop. */
  pulseBossAttack(intensity = 1): void {
    const graph = this.graph;
    if (!graph || !this.requested) return;
    const now = graph.context.currentTime + 0.003;
    const level = 0.025 + clamp01(intensity) * 0.025;
    playTone(graph, now, 0.13, 196, graph.boss, level);
    playTone(graph, now + 0.095, 0.16, 293.66, graph.boss, level * 0.75);
  }

  /** Cuts the mix down to an isolated Echo Core pulse. */
  triggerDeath(): void {
    const graph = this.graph;
    if (!graph || !this.requested) return;
    const now = graph.context.currentTime + 0.004;
    playTone(graph, now, 0.72, 55, graph.master, 0.055);
    playTone(graph, now + 0.16, 0.54, 110, graph.master, 0.026);
  }

  /** Signature rising motif used while the Echo Core pulls fragments inward. */
  triggerReconstruction(): void {
    const graph = this.graph;
    if (!graph || !this.requested) return;
    const now = graph.context.currentTime + 0.004;
    [164.81, 246.94, 329.63, 493.88].forEach((frequency, index) => {
      playTone(graph, now + index * 0.11, 0.3, frequency, graph.master, 0.025 + index * 0.004);
    });
  }

  /** Copyright-safe resolved Daily Run completion motif. */
  triggerCompletion(): void {
    const graph = this.graph;
    if (!graph || !this.requested) return;
    const now = graph.context.currentTime + 0.004;
    this.setBoss(0);
    [220, 277.18, 329.63, 440].forEach((frequency, index) => {
      playTone(graph, now + index * 0.12, 0.36, frequency, graph.master, 0.023 + index * 0.004);
    });
  }

  getSnapshot(): AdaptiveMusicSnapshot {
    return {
      ...this.phaseWeights,
      requested: this.requested,
      boss: this.bossWeight,
      death: this.deathWeight,
      graphActive: this.graph !== null,
    };
  }

  dispose(): void {
    this.requested = false;
    this.output = null;
    if (this.stopTimer !== null) {
      clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    this.removeOutputObserver();
    this.destroyGraph();
  }

  private handleOutput(output: AudioMusicOutput | null): void {
    this.output = output;
    if (!output || (this.graph && this.graph.context !== output.context)) this.destroyGraph();
    if (output && this.requested && !this.graph) this.graph = createGraph(output);
    this.syncGraph();
  }

  private syncGraph(): void {
    const graph = this.graph;
    if (!graph || graph.context.state === "closed") return;
    const now = graph.context.currentTime;
    const bossDuck = 1 - this.bossWeight * 0.42;
    const deathDuck = 1 - this.deathWeight * 0.72;

    smoothParameter(graph.master.gain, this.requested ? 0.52 * deathDuck : MIN_GAIN, now);
    smoothParameter(graph.filter.frequency, 3600 - this.deathWeight * 3220, now, 0.12);
    smoothParameter(graph.ambient.gain, (0.3 + this.phaseWeights.ambient * 0.7) * bossDuck, now);
    smoothParameter(graph.pressure.gain, this.phaseWeights.pressure * bossDuck, now);
    smoothParameter(graph.collapse.gain, this.phaseWeights.collapse * bossDuck, now);
    smoothParameter(graph.boss.gain, this.bossWeight, now, 0.14);
  }

  private destroyGraph(): void {
    const graph = this.graph;
    this.graph = null;
    if (!graph) return;
    for (const source of graph.sources) {
      try {
        source.stop();
      } catch {
        // Context teardown may already have stopped scheduled sources.
      }
      source.disconnect();
    }
    graph.ambient.disconnect();
    graph.pressure.disconnect();
    graph.collapse.disconnect();
    graph.boss.disconnect();
    graph.master.disconnect();
    graph.filter.disconnect();
  }
}

export const threadRunnerAdaptiveMusic = new AdaptiveMusicController((observer) =>
  threadRunnerAudio.observeMusicOutput(observer),
);
