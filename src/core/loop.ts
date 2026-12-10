/** Loop com timestep fixo para a física e renderização interpolada. */
export class FixedLoop {
  private acc = 0;
  private last = 0;
  private running = false;
  paused = false;
  physicsMs = 0;
  frameMs = 16.7;

  constructor(
    private readonly step: (dt: number) => void,
    private readonly render: (alpha: number, frameDt: number) => void,
    readonly hz: number,
  ) {}

  start() {
    this.running = true;
    this.last = performance.now();
    const tick = (now: number) => {
      if (!this.running) return;
      const frameDt = Math.min((now - this.last) / 1000, 0.1);
      this.frameMs = this.frameMs * 0.9 + (now - this.last) * 0.1;
      this.last = now;
      const dt = 1 / this.hz;
      if (!this.paused) {
        this.acc += frameDt;
        let n = 0;
        const t0 = performance.now();
        while (this.acc >= dt && n < 10) {
          this.step(dt);
          this.acc -= dt;
          n++;
        }
        if (n === 10) this.acc = 0; // evita espiral de atraso
        this.physicsMs = this.physicsMs * 0.9 + (performance.now() - t0) * 0.1;
      }
      this.render(this.paused ? 1 : this.acc / dt, frameDt);
      requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }

  stop() {
    this.running = false;
  }
}
